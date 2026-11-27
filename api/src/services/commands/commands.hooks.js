import errors from '@feathersjs/errors'
import authentication from '@feathersjs/authentication'
import { iff, isNot, disallow } from 'feathers-hooks-common'
import { hooks as coreHooks } from '@kalisio/kdk/core.api.js'

const { NotAuthenticated } = errors
const { authenticate } = authentication.hooks

// The commands service is distributed so that remote apps like the MCP hub use it on behalf of a user.
// As distributed calls skip authentication at app level (see distribution config) and are internal calls
// skipping authorisation, the user access token forwarded by the remote app is required and checked here.
function isRemoteCall (hook) {
  return Boolean(hook.params.fromRemote)
}

function requireRemoteAuthentication (hook) {
  if (!hook.params.authentication) throw new NotAuthenticated('Calling commands remotely requires the access token of a user')
  return hook
}

function forceAuthorisation (hook) {
  hook.params.checkAuthorisation = true
  return hook
}

const authoriseRemoteCall = iff(isRemoteCall, requireRemoteAuthentication, authenticate('jwt'), forceAuthorisation, coreHooks.authorise)
// Only remote apps like the MCP hub list and execute commands, external clients like the browser of a user
// can only send back the outcome of the commands they received with patch
const restrictToRemoteApps = iff(isNot(isRemoteCall), disallow('external'))

export default {
  before: {
    all: [authoriseRemoteCall],
    find: [restrictToRemoteApps],
    get: [restrictToRemoteApps],
    create: [restrictToRemoteApps]
  }
}
