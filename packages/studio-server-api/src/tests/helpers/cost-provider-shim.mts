// An explicitly installed test preload is inherited by owned execution
// processes too. Production startup never selects this module.
const endpoint = process.env.RIVET_ASYNC_TEST_COST_PROVIDER_URL;
if (endpoint) {
  const providerUrl = new URL(endpoint);
  if (providerUrl.protocol !== 'http:' || providerUrl.hostname !== '127.0.0.1')
    throw new Error('Requires local cost provider');
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (String(input) === 'https://api.typesafe.ai/v1/systemone')
      return nativeFetch(`${providerUrl.href.replace(/\/$/, '')}/v1/systemone`, init);
    if (String(input) === 'https://openrouter.ai/api/v1/chat/completions')
      return nativeFetch(`${providerUrl.href.replace(/\/$/, '')}/v1/chat/completions`, init);
    return nativeFetch(input, init);
  };
}
export {};
