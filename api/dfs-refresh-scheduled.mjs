import { handleSchedule } from '@vercel/schedules';
import { createRefreshHandler } from './dfs-refresh.mjs';

const run = createRefreshHandler();

export const POST = handleSchedule(async metadata => {
  if (metadata.name !== 'toolkit-preview-dfs-refresh' ||
      process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF !== 'feat/toolkit-pro-without-supabase') return;
  const token = process.env.DFS_RUNNER_TOKEN;
  if (!token) throw new Error('The preview runner has no configured credential.');

  let status;
  let receipt;
  const response = {
    setHeader() {},
    status(value) { status = value; return this; },
    json(value) { receipt = value; }
  };
  await run({ method: 'POST', headers: { authorization: 'Bearer ' + token } }, response);
  console.log('Toolkit preview scheduled refresh', {
    execution: metadata.executionId,
    run: receipt?.runId,
    state: receipt?.state,
    nbaFeed: receipt?.nba?.state,
    nbaSlate: receipt?.slates?.NBA?.state,
    nbaSalary: receipt?.salaries?.NBA?.state,
    nbaSalaryError: receipt?.salaries?.NBA?.code,
    nbaSalarySource: receipt?.salaries?.NBA?.source,
    nbaSalaryStatus: receipt?.salaries?.NBA?.httpStatus,
    nbaSlateStage: receipt?.slates?.NBA?.stage,
    nbaSlateEligible: receipt?.slates?.NBA?.validation?.matchedActivePlayers,
    nbaSlateUnverifiedTeams: receipt?.slates?.NBA?.validation?.unverifiedTeams?.length,
    nflSlate: receipt?.slates?.NFL?.state,
    nflSalary: receipt?.salaries?.NFL?.state,
    nflSalaryError: receipt?.salaries?.NFL?.code,
    nflSalarySource: receipt?.salaries?.NFL?.source,
    nflSalaryStatus: receipt?.salaries?.NFL?.httpStatus,
    nflOffenseWeek: receipt?.slates?.NFL?.availableWeek,
    nflDefenseWeek: receipt?.slates?.NFL?.requiredWeek,
    nflStage: receipt?.slates?.NFL?.code,
    weeklyNBA: receipt?.weeklyNBA?.state,
    weeklyNBAWeek: receipt?.weeklyNBA?.weekStart,
    weeklyNBAStage: receipt?.weeklyNBA?.stage,
    weeklyNBAError: receipt?.weeklyNBA?.errorType,
    weeklyNBASource: receipt?.weeklyNBA?.source,
    weeklyNBAStatus: receipt?.weeklyNBA?.httpStatus
  });
  if (status !== 200 || (receipt?.state !== 'already-running' &&
      receipt?.nba?.state !== 'published' && receipt?.slates?.NFL?.state !== 'published')) {
    throw new Error('The preview refresh did not publish a feed.');
  }
});
