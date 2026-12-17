import {
  resolveUiGraphComponentActionOutputStatePatch,
  type RivetWebAppActionResult,
  type UiGraphActionComponent,
} from '@valerypopoff/rivet2-node';

export type WebAppHttpAction = {
  component: UiGraphActionComponent;
  chatState?: Record<string, unknown>;
  browserStorage?: Record<string, unknown>;
  includeOutputs: boolean;
};

/** Apply the same projection before serialization in both execution paths. */
export function webAppHttpResult(
  action: WebAppHttpAction,
  outputs: RivetWebAppActionResult['outputs'],
  storagePatch: RivetWebAppActionResult['storagePatch'],
): RivetWebAppActionResult {
  return {
    // The HTTP compatibility envelope includes outputs. Public visitors only
    // receive the state and storage changes selected for the browser.
    outputs: action.includeOutputs ? outputs : {},
    statePatch: resolveUiGraphComponentActionOutputStatePatch(action.component, outputs, action.chatState ?? {}),
    storagePatch,
  };
}
