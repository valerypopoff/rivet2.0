import TextField from '@atlaskit/textfield';

import { ModeButton, ModeGroup, RouteSlugField } from '../SettingsControls';
import type { usePublicRoutesForm } from '../usePublicRoutesForm';
import type { useRuntimeLimitsForm } from '../useRuntimeLimitsForm';
import type { useWebAppAuthForm } from '../useWebAppAuthForm';

export function WebAppsSettingsTab({
  auth,
  limits,
  routes,
}: {
  auth: ReturnType<typeof useWebAppAuthForm>;
  limits: ReturnType<typeof useRuntimeLimitsForm>;
  routes: ReturnType<typeof usePublicRoutesForm>;
}) {
  const authHelp =
    auth.form.mode === 'oauth'
      ? 'Visitors must sign in with an allowed email unless you enable Allow public access for a published app in Project Settings.'
      : auth.form.mode === 'none'
        ? 'Web app routes are open at the API layer. Use this only behind another access-control layer.'
        : 'Web apps use the server UI sign-in method (Rivet key or admin OAuth). If the server UI is open, web apps are open too.';

  return (
    <div className="project-settings-tab-panel app-settings-web-apps-panel" role="tabpanel">
      <section className="app-settings-section" aria-label="Web app routes">
        <div className="app-settings-section-title">Routes</div>
        <div className="app-settings-field-grid" aria-busy={routes.controlsDisabled}>
          <RouteSlugField
            routes={routes}
            field="publishedAppsSlug"
            label="Published web app URL slug"
            placeholder="apps"
            help="Published web apps open from this top-level URL slug."
          />
          <RouteSlugField
            routes={routes}
            field="latestAppsSlug"
            label="Latest saved changes URL slug"
            placeholder="apps-latest"
            help="Latest saved draft web apps open from this top-level URL slug."
          />
        </div>
      </section>

      <section className="app-settings-section" aria-label="Web app auth">
        <div className="app-settings-section-title">Auth</div>
        <div className="app-settings-field-grid" aria-busy={auth.controlsDisabled}>
          <div className="app-settings-field">
            <span className="app-settings-field-label">How visitors access web apps</span>
            <ModeGroup label="Web app auth mode" wide>
              <ModeButton
                active={auth.form.mode === 'ui-gate'}
                disabled={auth.controlsDisabled}
                onClick={() => {
                  auth.setForm((form) => ({ ...form, mode: 'ui-gate' }));
                  auth.clearFeedback();
                }}
              >
                Key
              </ModeButton>
              <ModeButton
                active={auth.form.mode === 'oauth'}
                disabled={auth.controlsDisabled}
                onClick={() => {
                  auth.setForm((form) => ({ ...form, mode: 'oauth' }));
                  auth.clearFeedback();
                }}
              >
                OAuth
              </ModeButton>
              <ModeButton
                active={auth.form.mode === 'none'}
                disabled={auth.controlsDisabled}
                onClick={() => {
                  auth.setForm((form) => ({ ...form, mode: 'none' }));
                  auth.clearFeedback();
                }}
              >
                No gate
              </ModeButton>
            </ModeGroup>
            <span className="app-settings-field-help">{authHelp}</span>
          </div>
        </div>
      </section>

      <section className="app-settings-section" aria-label="Web app button data">
        <div className="app-settings-section-title">Button data</div>
        <div className="app-settings-field-grid" aria-busy={limits.controlsDisabled}>
          <label className="app-settings-field">
            <span className="app-settings-field-label">Maximum data sent by web app buttons</span>
            <TextField
              aria-label="Maximum web app button data in MiB"
              type="number"
              min={1}
              value={limits.form.webAppActionRequestLimitMiB}
              isDisabled={limits.controlsDisabled}
              elemAfterInput={<span className="app-settings-input-suffix">MiB</span>}
              onChange={(event) => {
                const value = event.currentTarget.value;
                limits.setForm((form) => ({ ...form, webAppActionRequestLimitMiB: value }));
                limits.clearFeedback();
              }}
            />
            <span className="app-settings-field-help">
              The largest JSON payload a web app button can send when it runs a graph. This applies to both published
              and latest saved web apps.
            </span>
            <span className="app-settings-field-help">
              Large payloads are buffered in the API process. If another reverse proxy sits in front of Rivet, configure
              it to allow at least this size too.
            </span>
          </label>
        </div>
      </section>
    </div>
  );
}
