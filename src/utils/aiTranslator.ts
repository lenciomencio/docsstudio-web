// AI translator for the layout-preserving PDF translation.
// It talks only to the provider chosen (and approved for sending) in the dialog. There is no failover here:
// another service would get the document text without consent, and its error would hide the real one.
import { AI_PROVIDERS, callAi, modelFor, type AiProviderId, type AiSettings } from '../ai/ai';
import { parseNumbered, translatePrompt, type Translator } from '../core/pdfTranslate';
import { maskForRoundTrip } from './piiCheck';

export function aiTranslator(o: { provider: AiProviderId; settings: AiSettings; target: string; mask?: boolean }): Translator {
  const { provider, settings } = o;
  const model = modelFor(settings, provider);
  return async a => {
    const r = o.mask ? maskForRoundTrip(a.map((x, i) => '[[' + (i + 1) + ']] ' + x).join('\n')) : null;
    const texts = r ? parseNumbered(r.masked, a.length) : a;
    let reply: string;
    try {
      reply = await callAi(provider, settings.apiKeys[provider] ?? '', model, [{ role: 'user', content: translatePrompt(texts, o.target) }], undefined, { noFailover: true });
    } catch (e) {
      throw new Error(AI_PROVIDERS[provider].badge + ': ' + ((e as Error)?.message || String(e)), { cause: e });
    }
    return parseNumbered(r ? r.restore(reply) : reply, a.length);
  };
}
