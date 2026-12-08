// The compact browser fixture is deliberately open. Actor recovery must exercise
// the same key sign-in contract as retained staging instead.
export function actorRecoveryApplicationValues(gate, images) {
  const values = gate.initialRetainedValues(images);
  return {
    ...values,
    env: { ...values.env, RIVET_SERVER_UI_AUTH_MODE: 'key', RIVET_REQUIRE_UI_GATE_KEY: 'true' },
  };
}
