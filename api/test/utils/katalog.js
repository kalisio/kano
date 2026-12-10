import _ from 'lodash'
// katalog is linked from the service-ekosystem in the development workspace (see the kano kli file)
import { createServer } from '@kalisio/service-katalog/src/server.js'
import layers from '@kalisio/service-katalog/config/layers.cjs'
import categories from '@kalisio/service-katalog/config/categories.cjs'
import sublegends from '@kalisio/service-katalog/config/sublegends.cjs'

// Both servers run in the same process, so katalog inherits the kano test configuration. As katalog builds
// its catalog content from its definition files in its own configuration (see its config/default.cjs),
// which is thus not loaded, the catalog content has to be given explicitly
export function createKatalogServer (options) {
  return createServer(_.defaults({}, options, { catalog: { layers, categories, sublegends } }))
}
