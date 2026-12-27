"""Create an approved full-week release using the existing private NBA producer."""
import concurrent.futures
import datetime
import hashlib
import json
import pathlib
import subprocess
from urllib.error import HTTPError

from nba_release import authorize

TEAMS = dict(enumerate('ATL BOS NOP CHI CLE DAL DEN DET GSW HOU IND LAC LAL MIA MIL MIN BKN NYK ORL PHI PHX POR SAC SAS OKC UTA WAS TOR MEM CHA'.split(), 1))
ESPN = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/'
WEEKLY_PATH = 'nba/roster-weekly.json'
# The dated ESPN scoreboards were reconciled to the published Dec. 28–Jan. 3
# schedule (4, 9, 6, 9, 6, 10 and 8 games). The range endpoint returns HTTP 400
# for this window. Match every event ID so a missing game cannot be silently
# treated as a team off day. Other weeks still require the range response.
VERIFIED_RANGE_IDS = {
    datetime.date(2026, 12, 28): tuple(str(game) for game in range(401910207, 401910259)),
}


def board_url(day):
    return f'{ESPN}scoreboard?dates={day:%Y%m%d}&limit=1000'


def roster_url(team):
    return f'{ESPN}teams/{team}/roster'


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def release_week(day):
    if day.weekday() == 0:
        return day
    if day.weekday() >= 5:
        return day + datetime.timedelta(days=7 - day.weekday())
    return None


def capture_week(fetch, week_start):
    dates = [week_start + datetime.timedelta(days=i) for i in range(7)]
    range_url = f'{ESPN}scoreboard?dates={dates[0]:%Y%m%d}-{dates[-1]:%Y%m%d}&limit=1000'
    try:
        range_ids = [str(event['id']) for event in fetch(range_url)['events']]
    except HTTPError as error:
        if error.code != 400 or week_start not in VERIFIED_RANGE_IDS:
            raise
        range_ids = VERIFIED_RANGE_IDS[week_start]
    if not range_ids or len(range_ids) != len(set(range_ids)):
        raise ValueError('NBA weekly schedule range is empty or contains duplicate games')
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        boards = dict(zip((board_url(day) for day in dates), pool.map(fetch, (board_url(day) for day in dates))))
        games, schedule_days, team_ids = [], [], set()
        for day in dates:
            board = boards[board_url(day)]
            day_games = []
            for event in board['events']:
                competition = event['competitions'][0]
                try:
                    team = {p['homeAway']: int(p['team']['id']) for p in competition['competitors']}
                except (KeyError, TypeError, ValueError):
                    raise ValueError(f'NBA matchup has unconfirmed teams on {day}') from None
                if set(team) != {'home', 'away'} or not set(team.values()) <= TEAMS.keys() or competition['status']['type']['state'] != 'pre':
                    raise ValueError(f'Unverified NBA matchup on {day}')
                team_ids.update(team.values())
                day_games.append(dict(id=str(event['id']), startsAt=event['date'], home=TEAMS[team['home']], away=TEAMS[team['away']]))
            games.extend(day_games)
            schedule_days.append(dict(day=day.isoformat(), gameIds=[g['id'] for g in day_games], sourceHash=fingerprint(board)))
        if sorted(game['id'] for game in games) != sorted(range_ids):
            raise ValueError('NBA daily schedules do not match the full-week schedule')
        urls = [roster_url(team) for team in sorted(team_ids)]
        rosters = dict(zip(urls, pool.map(fetch, urls)))
    identities = []
    for team in sorted(team_ids):
        roster = rosters[roster_url(team)]['athletes']
        if not roster:
            raise ValueError(f'Team roster is empty: {TEAMS[team]}')
        identities.extend(dict(id=str(athlete['id']), team=TEAMS[team]) for athlete in roster)
    return [day for day, receipt in zip(dates, schedule_days) if receipt['gameIds']], {**boards, **rosters}, dict(weekStart=week_start.isoformat(), games=games, scheduleDays=schedule_days, roster=identities)


def build_release(producer, data, frozen_manifest, repo, work, week_start):
    dates, captures, manifest = capture_week(producer.fetch, week_start)
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as pool:
        list(pool.map(producer.injury, (day.isoformat() for day in dates)))
    original_fetch = producer.fetch
    producer.fetch = captures.__getitem__
    try:
        for day in dates:
            snapshot = producer.ROOT / 'forward' / 'predictions' / f'{day}.json'
            snapshot.unlink(missing_ok=True)
            producer.forecast(day, data, frozen_manifest)
    finally:
        producer.fetch = original_fetch

    paths, absences = [], []
    scheduled = {g['id']: g for g in manifest['games']}
    simulator_hash = hashlib.sha256((producer.ROOT/'src'/'simulate_slate.py').read_bytes()).hexdigest()
    for day in dates:
        source = producer.ROOT / 'forward' / 'predictions' / f'{day}.json'
        raw = source.read_bytes()
        snapshot = json.loads(raw)
        captured = snapshot['createdAt']
        release = authorize(producer.ROOT, snapshot, repo / 'config/nba-incumbent-release.json')
        evidence_path = producer.ROOT / 'data' / 'injury_reports' / f'{day}.meta.json'
        evidence = json.loads(evidence_path.read_text()) if evidence_path.is_file() else None
        players = []
        for row in snapshot['predictions']:
            game = scheduled[str(row['game'])]
            team = TEAMS[row['team']]
            if team not in (game['home'], game['away']):
                raise ValueError('NBA model team does not match the verified fixture')
            if row['status_asof_capture'] == 'Out' and evidence:
                absences.append(dict(id=str(row['player']), gameId=game['id'], asOf=evidence['capturedAt'], evidenceHash=evidence['sha256']))
            if row['model']['MIN'] <= 0:
                continue
            opponent = game['away'] if team == game['home'] else game['home']
            players.append(dict(id=str(row['player']), name=row['name'], team=team, opponent=opponent,
                                gameId=game['id'], startsAt=row['start'], statline=row['model'],
                                projection=row['DraftKings'], fantasyPoints={k:row[k] for k in ('Yahoo','ESPN','DraftKings')}))
        artifact = dict(schemaVersion=1, kind='projections', sport='NBA', publishApproved=True,
                        capturedAt=captured, validUntil=min(g['start'] for g in snapshot['fixtures']),
                        provenance=dict(model=snapshot['model'], modelHash=snapshot['modelFingerprint'],
                                        sourceHash=hashlib.sha256(raw).hexdigest(),
                                        simulatorHash=simulator_hash,
                                        releaseAuthorization=release), players=players)
        target = work / f'weekly-{day}.json'
        target.write_text(json.dumps(artifact, allow_nan=False))
        paths.append(str(target))
    manifest['absences'] = absences
    schedule_path = work / 'weekly-game-manifest.json'
    schedule_path.write_text(json.dumps(manifest))
    output = work / 'roster-weekly.json'
    result = subprocess.run(['node', str(repo / 'scripts/pro/build-nba-roster-weekly.mjs'),
                             str(schedule_path), str(output), *paths], capture_output=True, text=True, timeout=30)
    if result.returncode:
        message = next((line for line in result.stderr.splitlines() if line.startswith('Error:')), 'Full-week NBA validation failed')
        raise ValueError(message)
    return json.loads(output.read_bytes())
