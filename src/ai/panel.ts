import { h, choose, modal, toast } from '../ui';
import { renderMarkdown } from './md';
import {
  AI_PROVIDERS, AiMessage, AiProviderId,
  loadAiSettings, saveAiSettings, clearAiKey,
  callAi, shareTextToGrokBot, shareFileToGrokBot, OFFICIAL_LETTER_PROMPT, buildLetterDeadlinePrompt,
} from './ai';
import { extractDeadlines, exportIcsEvent } from '../utils/deadlines';
import { redactPiiText } from '../utils/piiCheck';
import { t7 } from '../i18n7';

export interface AiLanguageOption {
  code: string;
  bcp47: string;
  value: string;
  label: string;
}

/** All 21 supported AI translate & Read Aloud languages (incl. Greek, Chinese, Japanese). */
export const AI_LANGUAGES: readonly AiLanguageOption[] = [
  { code: 'sr', bcp47: 'sr-Latn-RS', value: 'srpski (ijekavica, latinica)', label: 'SR · Srpski (latinica)' },
  { code: 'sr-Cyrl', bcp47: 'sr-RS', value: 'srpski (ćirilica)', label: 'СР · Српски (ћирилица)' },
  { code: 'bs', bcp47: 'bs-BA', value: 'bosanski', label: 'BS · Bosanski' },
  { code: 'hr', bcp47: 'hr-HR', value: 'hrvatski', label: 'HR · Hrvatski' },
  { code: 'de', bcp47: 'de-DE', value: 'njemački (Deutsch)', label: 'DE · Deutsch' },
  { code: 'en', bcp47: 'en-GB', value: 'engleski (English)', label: 'EN · English' },
  { code: 'fr', bcp47: 'fr-FR', value: 'francuski (Français)', label: 'FR · Français' },
  { code: 'es', bcp47: 'es-ES', value: 'španski (Español)', label: 'ES · Español' },
  { code: 'it', bcp47: 'it-IT', value: 'italijanski (Italiano)', label: 'IT · Italiano' },
  { code: 'tr', bcp47: 'tr-TR', value: 'turski (Türkçe)', label: 'TR · Türkçe' },
  { code: 'ar', bcp47: 'ar-SA', value: 'arapski (العربية)', label: 'AR · العربية' },
  { code: 'ru', bcp47: 'ru-RU', value: 'ruski (Русский)', label: 'RU · Русский' },
  { code: 'pl', bcp47: 'pl-PL', value: 'poljski (Polski)', label: 'PL · Polski' },
  { code: 'uk', bcp47: 'uk-UA', value: 'ukrajinski (Українська)', label: 'UK · Українська' },
  { code: 'nl', bcp47: 'nl-NL', value: 'holandski (Nederlands)', label: 'NL · Nederlands' },
  { code: 'pt', bcp47: 'pt-PT', value: 'portugalski (Português)', label: 'PT · Português' },
  { code: 'sl', bcp47: 'sl-SI', value: 'slovenački (Slovenščina)', label: 'SL · Slovenščina' },
  { code: 'sq', bcp47: 'sq-AL', value: 'albanski (Shqip)', label: 'SQ · Shqip' },
  { code: 'el', bcp47: 'el-GR', value: 'grčki (Ελληνικά)', label: 'EL · Ελληνικά' },
  { code: 'zh', bcp47: 'zh-CN', value: 'kineski (中文)', label: 'ZH · 中文' },
  { code: 'ja', bcp47: 'ja-JP', value: 'japanski (日本語)', label: 'JA · 日本語' },
];

let aiSendApprovedSession = false;

export function resetAiSendConfirmationSession() {
  aiSendApprovedSession = false;
}

let aiMaskPiiSession = true;

/** Displays a privacy confirmation modal with live PII auto-redaction preview before sending text to an online AI provider. */
export function confirmAiExternalSendWithRedaction(
  providerName: string,
  docTitle: string,
  docText = '',
): Promise<{ approved: boolean; text: string; redacted: boolean }> {
  const red = redactPiiText(docText);
  if (aiSendApprovedSession) {
    const useMask = aiMaskPiiSession && red.count > 0;
    return Promise.resolve({ approved: true, text: useMask ? red.redacted : docText, redacted: useMask });
  }
  return new Promise(resolve => {
    let settled = false;
    const maskCheck = h('input', {
      type: 'checkbox',
      checked: red.count > 0,
      'data-testid': 'ai-mask-pii-toggle',
    }) as HTMLInputElement;

    const previewEl = h('pre', {
      'data-testid': 'ai-mask-preview',
      style: {
        margin: '0',
        padding: '8px 10px',
        maxHeight: '130px',
        overflow: 'auto',
        fontSize: '11px',
        background: 'rgba(0,0,0,0.28)',
        borderRadius: '6px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      },
    }, (maskCheck.checked ? red.redacted : docText).slice(0, 600));

    maskCheck.onchange = () => {
      previewEl.textContent = (maskCheck.checked ? red.redacted : docText).slice(0, 600);
    };

    const done = (approved: boolean) => {
      if (settled) return;
      settled = true;
      const useMask = maskCheck.checked && red.count > 0;
      m.close();
      resolve({ approved, text: useMask ? red.redacted : docText, redacted: useMask });
    };

    const piiSummary = red.count > 0
      ? `${t7('aiMaskDetected')} ${red.count} (IBAN: ${red.counts.iban}, Steuer-ID: ${red.counts.steuerId}, Email: ${red.counts.email}, Phone: ${red.counts.phone})`
      : '';

    const m = modal(t7('aiSendTitle'), h('div', { class: 'stack', 'data-testid': 'ai-confirm-modal' },
      h('p', { style: { margin: '0' } }, `${docTitle} → ${providerName}`),
      h('p', { class: 'ai-privacy' }, t7('aiSendPrivacy')),
      docText ? h('div', { class: 'stack', style: { gap: '6px' } },
        piiSummary ? h('div', { class: 'v6-alert warn', 'data-testid': 'ai-pii-summary' }, piiSummary) : null,
        h('label', { class: 'row', style: { gap: '8px', alignItems: 'center', fontSize: '13px' } }, maskCheck, t7('aiMaskToggle')),
        h('div', { class: 'muted', style: { fontSize: '11px' } }, t7('aiMaskPreview')),
        previewEl,
      ) : null,
      h('div', { class: 'row wrap end' },
        h('button', { class: 'btn', 'data-testid': 'ai-confirm-cancel', onclick: () => done(false) }, t7('cancel')),
        h('button', { class: 'btn', 'data-testid': 'ai-confirm-session', onclick: () => { aiSendApprovedSession = true; aiMaskPiiSession = maskCheck.checked; done(true); } }, t7('aiSendSession')),
        h('button', { class: 'btn primary', 'data-testid': 'ai-confirm-once', onclick: () => done(true) }, t7('aiSendOnce')),
      ),
    ));
  });
}

/** Displays a clear privacy confirmation modal before sending document text to an online AI provider. */
export async function confirmAiExternalSend(providerName: string, docTitle: string): Promise<boolean> {
  const res = await confirmAiExternalSendWithRedaction(providerName, docTitle, '');
  return res.approved;
}

export interface AiDocContext {
  title: () => string;
  /** Returns currently selected text (if any), else current page / document text. */
  getSelectedOrCurrentText: () => Promise<string>;
  /** Returns broader document text for AI analysis (safe-truncated automatically). */
  getDocumentText: () => Promise<string>;
  /** Optional: returns the full document file bytes for 1-tap "Pošalji fajl Grok Botu". */
  getDocumentFile?: () => Promise<{ filename: string; mime: string; bytes: Uint8Array }>;
  /** Optional: inserts AI reply into the open document (e.g. Word). */
  insertText?: (text: string) => void;
}

/** Variant A: 1-tap "Pošalji Grok Botu" action (choice between text or full file when file is available). */
export async function triggerSendToGrokBot(ctx: AiDocContext) {
  const opts = [
    { value: 'text', label: '📝 Pošalji tekst (izabrano / stranica)', hint: 'Brzo dijeljenje teksta direktno u Grok Bot chat' },
    { value: 'letter', label: '📬 Objasni dopis (rokovi i iznosi) u Grok Botu', hint: 'Šalje tekst dopisa sa gotovim uputstvom za rokove, iznose i IBAN' },
  ];
  if (ctx.getDocumentFile) {
    opts.push({ value: 'file', label: '📎 Pošalji cijeli dokument (fajl)', hint: 'Dijeli cijeli fajl preko Android / Web share menija' });
  }
  const pick = opts.length === 1 ? 'text' : await choose('🤖 Pošalji Grok Botu', opts);
  if (!pick) return;
  if (pick === 'letter') {
    toast('Pripremam dopis za Grok Bota…', 1500);
    const txt = await ctx.getDocumentText();
    await shareTextToGrokBot(buildLetterDeadlinePrompt(txt), ctx.title());
    return;
  }
  if (pick === 'text') {
    toast('Pripremam tekst…', 1500);
    const txt = await ctx.getSelectedOrCurrentText();
    await shareTextToGrokBot(txt, ctx.title());
  } else if (pick === 'file' && ctx.getDocumentFile) {
    toast('Pripremam fajl…', 1800);
    try {
      const f = await ctx.getDocumentFile();
      await shareFileToGrokBot(f.filename, f.mime, f.bytes);
    } catch (e) {
      toast('Greška pri pripremi fajla: ' + (e as Error).message, 3500);
    }
  }
}

/**
 * Attaches the collapsible Variant B AI Assistant panel to an editor root
 * and returns the two topbar buttons: [Grok Bot 1-tap share, AI Assistant toggle].
 */
export function attachAiControls(root: HTMLElement, ctx: AiDocContext): { buttons: HTMLElement[]; dispose: () => void } {
  let open = false;
  let showSettings = false;
  let busy = false;
  const messages: AiMessage[] = [];

  const panel = h('aside', { class: 'ai-panel', 'data-testid': 'ai-panel', style: { display: 'none' } });
  const settingsBox = h('div', { class: 'ai-settings stack', style: { display: 'none' } });
  const chatBox = h('div', { class: 'ai-chat', 'data-testid': 'ai-chat' });
  const statusLine = h('div', { class: 'ai-status muted' });
  const langSel = h('select', { class: 'ai-lang-sel', 'aria-label': 'Jezik prevoda', 'data-testid': 'ai-lang' },
    ...AI_LANGUAGES.map(l => h('option', { value: l.value }, l.label)),
  ) as HTMLSelectElement;

  const input = h('textarea', {
    class: 'ai-input',
    rows: 2,
    placeholder: 'Postavi pitanje o dokumentu…',
    'data-testid': 'ai-input',
  }) as HTMLTextAreaElement;
  const sendBtn = h('button', { class: 'btn primary ai-send', 'data-testid': 'ai-send', onclick: () => askPrompt(input.value) }, '➤') as HTMLButtonElement;

  function renderSettings() {
    const s = loadAiSettings();
    const provSel = h('select', { class: 'input', 'data-testid': 'ai-provider' },
      (Object.keys(AI_PROVIDERS) as AiProviderId[]).map(id =>
        h('option', { value: id, selected: s.provider === id }, AI_PROVIDERS[id].name),
      ),
    ) as HTMLSelectElement;
    const modelInput = h('input', { class: 'input', type: 'text', value: s.model, placeholder: AI_PROVIDERS[s.provider].defaultModel, 'data-testid': 'ai-model' }) as HTMLInputElement;
    const keyInput = h('input', {
      class: 'input',
      type: 'password',
      autocomplete: 'off',
      value: s.apiKeys[s.provider] || '',
      placeholder: AI_PROVIDERS[s.provider].keyPlaceholder,
      'data-testid': 'ai-key',
    }) as HTMLInputElement;
    const testStatus = h('p', { class: 'muted', style: { margin: '0', fontSize: '13px' } });

    provSel.onchange = () => {
      const p = provSel.value as AiProviderId;
      const cur = loadAiSettings();
      modelInput.value = AI_PROVIDERS[p].defaultModel;
      modelInput.placeholder = AI_PROVIDERS[p].defaultModel;
      keyInput.value = cur.apiKeys[p] || '';
      keyInput.placeholder = AI_PROVIDERS[p].keyPlaceholder;
    };

    const saveCurrent = () => {
      const cur = loadAiSettings();
      const p = provSel.value as AiProviderId;
      cur.provider = p;
      cur.model = modelInput.value.trim() || AI_PROVIDERS[p].defaultModel;
      if (keyInput.value.trim()) cur.apiKeys[p] = keyInput.value.trim();
      else delete cur.apiKeys[p];
      saveAiSettings(cur);
      return cur;
    };

    settingsBox.replaceChildren(
      h('p', { class: 'ai-privacy' }, '🌐 Online opcija: AI sa API ključem i opciona Google Drive sinhronizacija koriste internet. Sve ostale funkcije (PDF, Word, Excel, OCR, Sef, E-računi, GiroCode) rade 100% offline. Ključ ostaje samo na ovom uređaju.'),
      h('label', { class: 'field' }, h('span', {}, 'Provajder'), provSel),
      h('label', { class: 'field' }, h('span', {}, 'Model'), modelInput),
      h('label', { class: 'field' }, h('span', {}, 'API ključ'), keyInput),
      testStatus,
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', 'data-testid': 'ai-save-settings', onclick: () => { saveCurrent(); toast('AI podešavanja sačuvana ✓'); setSettingsOpen(false); } }, 'Sačuvaj'),
        h('button', { class: 'btn', 'data-testid': 'ai-test-btn', onclick: async () => {
          const cur = saveCurrent();
          const key = cur.apiKeys[cur.provider] || '';
          if (!key) { testStatus.textContent = 'Unesi API ključ prije testiranja.'; testStatus.className = 'error'; return; }
          testStatus.textContent = 'Testiram vezu…'; testStatus.className = 'muted';
          try {
            const reply = await callAi(cur.provider, key, cur.model, [{ role: 'user', content: 'Odgovori samo sa: OK' }]);
            testStatus.textContent = '✓ Veza radi (' + AI_PROVIDERS[cur.provider].badge + '): ' + reply.slice(0, 40);
            testStatus.className = '';
          } catch (e) {
            testStatus.textContent = '✕ Greška: ' + (e as Error).message;
            testStatus.className = 'error';
          }
        } }, 'Testiraj vezu'),
        h('button', { class: 'btn', onclick: () => { const p = provSel.value as AiProviderId; clearAiKey(p); keyInput.value = ''; toast('Ključ obrisan.'); } }, 'Obriši ključ'),
      ),
    );
  }

  function renderMessages() {
    if (!messages.length) {
      chatBox.replaceChildren(
        h('div', { class: 'ai-empty muted' },
          h('p', {}, 'Izaberi brzu radnju iznad ili postavi pitanje o otvorenom dokumentu.'),
          h('p', { style: { fontSize: '12px' } }, '💡 Savjet: Za besplatnu upotrebu klikni ⚙️ i unesi svoj Gemini ili Groq ključ, ili koristi 🤖 „Pošalji Grok Botu“.'),
        ),
      );
      return;
    }
    chatBox.replaceChildren(
      ...messages.map(m => {
        const textBox = h('div', { class: 'ai-msg-text' });
        if (m.role === 'assistant') textBox.appendChild(renderMarkdown(m.content));
        else textBox.textContent = m.content;

        const detectedDates = m.role === 'assistant' ? extractDeadlines(m.content).slice(0, 3) : [];
        const bubble = h('div', { class: 'ai-msg ai-msg-' + m.role },
          textBox,
          m.role === 'assistant'
            ? h('div', { class: 'ai-msg-actions' },
                h('button', { class: 'ai-mini-btn', onclick: async () => {
                  try { await navigator.clipboard.writeText(m.content); toast('Odgovor kopiran ✓'); } catch { toast('Kopiranje nije uspjelo'); }
                } }, '📋 Kopiraj'),
                ctx.insertText
                  ? h('button', { class: 'ai-mini-btn', onclick: () => { ctx.insertText!(m.content); toast('Ubačeno u dokument ✓'); } }, '➕ Ubaci u dokument')
                  : null,
                ...detectedDates.map(d =>
                  h('button', {
                    class: 'ai-mini-btn',
                    onclick: () => exportIcsEvent({
                      title: d.label + ': ' + ctx.title(),
                      dateISO: d.dateISO,
                      description: d.context,
                      docName: ctx.title(),
                    }),
                  }, '📅 ' + d.displayDate + ' (.ics)'),
                ),
              )
            : null,
        );
        return bubble;
      }),
    );
    chatBox.scrollTop = chatBox.scrollHeight;
  }

  async function askPrompt(rawPrompt: string) {
    const prompt = rawPrompt.trim();
    if (!prompt || busy) return;
    const s = loadAiSettings();
    const key = s.apiKeys[s.provider] || '';
    if (!key) {
      setSettingsOpen(true);
      toast('Unesi svoj besplatni Gemini / Groq ili xAI ključ u podešavanjima, ili koristi „Pošalji Grok Botu“.', 4000);
      return;
    }
    const rawDocText = await ctx.getDocumentText();
    const confirmRes = await confirmAiExternalSendWithRedaction(AI_PROVIDERS[s.provider].name, ctx.title(), rawDocText);
    if (!confirmRes.approved) return;

    busy = true;
    sendBtn.disabled = true;
    input.value = '';
    messages.push({ role: 'user', content: prompt });
    renderMessages();
    statusLine.textContent = '⏳ ' + AI_PROVIDERS[s.provider].badge + '…';
    try {
      const reply = await callAi(s.provider, key, s.model, messages.slice(-8), confirmRes.text);
      messages.push({ role: 'assistant', content: reply });
      statusLine.textContent = '';
    } catch (e) {
      messages.push({ role: 'assistant', content: '⚠️ Greška: ' + (e as Error).message });
      statusLine.textContent = '';
    } finally {
      busy = false;
      sendBtn.disabled = false;
      renderMessages();
    }
  }

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askPrompt(input.value); }
  });

  const quickBar = h('div', { class: 'ai-quick' },
    h('button', { class: 'ai-chip', 'data-testid': 'ai-summarize', onclick: () => askPrompt('Sažmi ovaj dokument jasno i pregledno u nekoliko pasusa.') }, '📝 Sažmi'),
    h('button', { class: 'ai-chip', 'data-testid': 'ai-letter-deadlines', onclick: () => askPrompt(OFFICIAL_LETTER_PROMPT) }, '📬 Objasni dopis (rokovi i iznosi)'),
    h('button', { class: 'ai-chip', 'data-testid': 'ai-keypoints', onclick: () => askPrompt('Izvuci najvažnije ključne tačke, datume, iznose i akcione korake iz ovog dokumenta.') }, '🎯 Ključne tačke'),
    h('div', { class: 'ai-translate-wrap' },
      h('button', { class: 'ai-chip', 'data-testid': 'ai-translate', onclick: () => askPrompt('Prevedi sadržaj ovog dokumenta na ' + langSel.value + ', čuvajući strukturu i značenje.') }, '🌐 Prevedi'),
      langSel,
    ),
  );

  panel.append(
    h('div', { class: 'ai-head' },
      h('strong', {}, '✨ AI pomoćnik'),
      h('div', { class: 'row' },
        h('button', { class: 'icon-btn', title: 'Pošalji Grok Botu (besplatno)', onclick: () => triggerSendToGrokBot(ctx) }, '🤖'),
        h('button', { class: 'icon-btn', title: 'AI podešavanja (API ključ)', 'data-testid': 'ai-settings-btn', onclick: () => {
          setSettingsOpen(!showSettings);
        } }, '⚙️'),
        h('button', { class: 'icon-btn', title: 'Zatvori AI panel', onclick: () => toggle(false) }, '✕'),
      ),
    ),
    settingsBox,
    quickBar,
    chatBox,
    statusLine,
    h('div', { class: 'ai-compose' }, input, sendBtn),
  );
  renderMessages();
  root.append(panel);

  function toggle(force?: boolean) {
    open = force !== undefined ? force : !open;
    panel.style.display = open ? 'flex' : 'none';
    root.classList.toggle('ai-open', open);
    if (open) {
      const s = loadAiSettings();
      if (!s.apiKeys[s.provider]) {
        setSettingsOpen(true);
      }
    }
  }

  /** Settings mode takes the whole panel body: chat, quick actions, status and compose are hidden until closed. */
  function setSettingsOpen(flag: boolean) {
    showSettings = flag;
    settingsBox.style.display = flag ? '' : 'none';
    panel.classList.toggle('settings-open', flag);
    if (flag) renderSettings();
  }

  const grokBtn = h('button', {
    class: 'btn ai-top-btn',
    title: 'Pošalji Grok Botu (besplatno, 1 dodir)',
    'data-testid': 'send-grok-bot',
    onclick: () => triggerSendToGrokBot(ctx),
  }, '🤖 Grok Bot');

  const aiBtn = h('button', {
    class: 'btn ai-top-btn',
    title: 'Ugrađeni AI pomoćnik',
    'data-testid': 'ai-panel-btn',
    onclick: () => toggle(),
  }, '✨ AI');

  return {
    buttons: [grokBtn, aiBtn],
    dispose: () => { panel.remove(); root.classList.remove('ai-open'); },
  };
}
