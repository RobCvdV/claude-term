import type { IntegrationStatus } from '../shared/types'
import { JENKINS_URL } from '../shared/repo-links'
import { jenkinsAuth } from './ci-data'
import { bitbucketCreds } from './bitbucket-api'
import { jiraStatus } from './jira-client'
import { githubLogin } from './pr-list'
import { loginShellEnv } from './shell-env'
import { deviceFarmCreds } from './e2e-status'

export async function integrationStatus(): Promise<IntegrationStatus> {
  const env = await loginShellEnv()
  return {
    jira: jiraStatus(),
    bitbucket: !!(await bitbucketCreds()),
    github: await githubLogin(),
    circleci: !!(env['CIRCLECI_TOKEN'] ?? env['CIRCLE_TOKEN']),
    jenkins: !!jenkinsAuth(env, JENKINS_URL),
    devicefarm: !!(await deviceFarmCreds())
  }
}
