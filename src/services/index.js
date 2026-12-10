import _ from 'lodash'
import logger from 'loglevel'
import kdkCore, { utils as kCoreUtils } from '@kalisio/kdk/core.client'
import kdkMap from '@kalisio/kdk/map.client.map'

export default async function () {
  const api = this

  // Set up our plugin services
  try {
    await api.configure(kdkCore)
    await api.configure(kdkMap)

    // Declare additional services for the app
    api.createService('catalog')
    api.createService('projects')
    api.createService('features')
    api.createService('events', { methods: ['create'] })
    // Events sent by the server must all be listed, including the standard ones, otherwise the client re-emits the standard ones
    // itself, eg 'patched' after a patch, which the socket client forwards to the server with the hook context failing to be serialized
    const standardServiceEvents = ['created', 'updated', 'patched', 'removed']
    // Commands service sending the commands targeting this client, e.g. from the MCP hub,
    // the client can only send back the outcome of the commands it received
    api.createService('commands', { methods: ['patch'], events: _.concat(standardServiceEvents, ['command']) })
    // Browser windows of the user registered to execute commands, one of them being the target of the commands, ie the window driven by AI agents
    // A window might register with the ID of another one, eg a duplicated tab having a copy of its session storage,
    // the conflict is handled by registering again with a new ID so that it is only logged instead of being notified
    const ignoreRegistrationConflict = (hook) => {
      if (hook.error.name === 'Conflict') hook.error.ignore = true
      return hook
    }
    api.createService('command-clients', {
      methods: ['find', 'get', 'create', 'patch'],
      events: _.concat(standardServiceEvents, ['target']),
      hooks: { error: { create: [ignoreRegistrationConflict] } }
    })
    // Restore previous settings if any
    const settingsService = api.getService('settings')
    if (settingsService) settingsService.restoreSettings()
    // Create required services for offline mode
    await kCoreUtils.createOfflineServices()
    // Need to wait for authentication before initializing offline document
    // FIXME: Do it based on the 'login' event does not work fine due to interleaved async operations,
    // we now do this in the KDK session management to be sure of the operation order
    /*
    api.on('login', async () => {
      await kCoreUtils.setOfflineServicesDocumentHandle()
    })
    */
  } catch (error) {
    logger.error(error.message)
  }
}
