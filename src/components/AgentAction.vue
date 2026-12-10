<template>
  <KAction
    ref="action"
    v-bind="props"
    :toggled="commandClientState.target"
    :handler="onMakeTarget"
  />
</template>

<script setup>
import _ from 'lodash'
import { ref } from 'vue'
import logger from 'loglevel'
import { Notify } from 'quasar'
import { i18n, utils as kdkCoreUtils } from '@kalisio/kdk/core.client'
import KAction from '@kalisio/kdk/core/client/components/action/KAction.vue'
import { commandClientState, makeCommandClientTarget } from '../commands'

// Action showing whether this window is the one driven by AI agents, ie the target of the commands of the user
// sent through the Kalisio MCP hub, clicking it makes this window the target

// Props
const props = defineProps(_.defaults({
  icon: { type: String, default: 'las la-robot' },
  // Label used by the item renderer, eg in the left pane, tooltip by the button renderer
  label: { type: String, default: 'AgentAction.MAKE_TARGET' },
  tooltip: { type: String, default: 'AgentAction.MAKE_TARGET' },
  toggle: { type: Object, default: () => ({ color: 'primary', label: 'AgentAction.TARGET', tooltip: 'AgentAction.TARGET' }) }
}, _.omit(kdkCoreUtils.actionProps, ['url', 'handler', 'dialog', 'route', 'closePopup', 'toggled'])))

// Data
const action = ref(null)

// Functions
async function onMakeTarget () {
  // The action has been toggled off by the click, as this window is already the target toggle it on again
  if (commandClientState.target) {
    action.value.toggle()
    return
  }
  try {
    await makeCommandClientTarget()
    Notify.create({ type: 'positive', message: i18n.t('AgentAction.TARGET_SET') })
  } catch (error) {
    // Toggle the action off again
    action.value.toggle()
    logger.error('[KANO] Cannot make this window the target of AI agents', error)
  }
}
</script>
