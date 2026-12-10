import kCore, { createDefaultUsers, createDefaultTags, createDefaultConfigurations, decorateDistributedService, permissions } from '@kalisio/kdk/core.api.js'
import kMap, { createFeaturesService, createDefaultStyles } from '@kalisio/kdk/map.api.js'
import makeDebug from 'debug'
import { createCommandRegistry } from '@kalisio/feathers-commands'
import { createCommandsService, publishCommandsService, createCommandClientsService, publishCommandClientsService } from '@kalisio/feathers-commands/server'
import { commands } from '../../common/commands.mjs'
import commandsHooks from './services/commands/commands.hooks.js'
import commandClientsHooks from './services/command-clients/command-clients.hooks.js'
import fs from 'fs-extra'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const modelsPath = path.join(__dirname, 'models')
const servicesPath = path.join(__dirname, 'services')
const debug = makeDebug('kano:services')

export default async function () {
  const app = this

  // Set up our plugin services
  try {
    const packageInfo = fs.readJsonSync(path.join(__dirname, '../../package.json'))
    app.use(app.get('apiPath') + '/capabilities', (req, res, next) => {
      const response = {
        name: 'kano',
        domain: app.get('domain'),
        gateway: app.get('gateway'),
        // Allow to override version number for custom build
        version: (process.env.VERSION ? process.env.VERSION : packageInfo.version),
        cesium: app.get('cesium'),
        mapillary: app.get('mapillary'),
        panoramax: app.get('panoramax')
      }
      if (process.env.BUILD_NUMBER) {
        response.buildNumber = process.env.BUILD_NUMBER
      }
      res.json(response)
    })
    app.on('service', async service => {
      // Make remote services compliant with our internal app services so that permissions can be used
      if (service.key && (service.key !== 'kano')) {
        // Jump from remote service descriptor to actual service instance
        service = decorateDistributedService.call(app, service)
        // Register default permissions for it
        debug('Registering permissions for remote service ', service.name)
        permissions.defineAbilities.registerHook((subject, can, cannot) => {
          can('service', service.name)
          can('read', service.name)
          // Specific case of weacast probe service that requires create permissions for probing
          if (service.name === 'probes') can('create', service.name)
        })
        // We then need to update abilities cache
        const authorisationService = app.getService('authorisations')
        if (authorisationService) authorisationService.clearAbilities()
        // Apply Kano-specific catalog hooks to the remote catalog service
        if (service.key === 'katalog' && service.name === 'catalog') {
          await app.configureService('catalog', service, servicesPath)
        }
      }
    })
    await app.configure(kCore)
    await app.configureService('authentication', app.getService('authentication'), servicesPath)
    await app.configureService('users', app.getService('users'), servicesPath)
    await app.configure(kMap)
  } catch (error) {
    app.logger.error(error.message)
  }

  // Service to store user features first as catalog layers use it
  const featuresService = await createFeaturesService.call(app, { collection: 'features' })
  await app.configureService('features', featuresService, servicesPath)

  // Initialize defaults
  await createDefaultConfigurations.call(app)
  await createDefaultUsers.call(app)
  await createDefaultStyles.call(app)
  await createDefaultTags.call(app)

  // Event bus service
  app.declareService('events', {
    async create (data, params) {
      this.emit('event', data)
    }
  }, {
    events: ['event'],
    methods: ['create']
  })

  // Browser windows of users registering to execute client commands, one of them per user being the target of its commands,
  // ie the window driven by AI agents. It is not distributed as it manages the real-time connections of the server (see distribution config).
  const commandClientsService = app.declareService('command-clients', createCommandClientsService(), {
    methods: ['find', 'get', 'create', 'patch'],
    events: ['target']
  })
  commandClientsService.hooks(commandClientsHooks)
  publishCommandClientsService(app, commandClientsService)

  // Commands service exposing the commands of Kano, eg as MCP tools through the Kalisio MCP hub.
  // Commands targeting the client are sent to the target window of the user, which sends back the outcome with patch.
  // The service is distributed so that the hub discovers it, but not its events which only target the clients of users.
  const commandsService = app.declareService('commands', createCommandsService(Object.assign({
    registry: createCommandRegistry(commands),
    clients: commandClientsService
  }, app.get('commands'))), {
    methods: ['find', 'get', 'create', 'patch'],
    events: ['command'],
    distributedEvents: []
  })
  commandsService.hooks(commandsHooks)
  publishCommandsService(app, commandsService)
}
