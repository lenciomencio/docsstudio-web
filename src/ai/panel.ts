import { copyTextToClipboard } from '../android';
import { h, choose, modal, toast } from '../ui';
import { renderMarkdown } from './md';
import {
  AI_PROVIDERS, AI_PROVIDER_ORDER, modelFor, selectProvider, setProviderModel, AiMessage, AiProviderId,
  loadAiSettings, saveAiSettings, clearAiKey,
  callAi, aiReady, getAiPrivacy, normalizeLocalUrl, DEFAULT_LOCAL_URL, shareTextToGrokBot, shareFileToGrokBot, OFFICIAL_LETTER_PROMPT, buildLetterDeadlinePrompt,
} from './ai';
import type { AiExtra } from './ai';
import { modelSeesImages } from './ai';
import {
  parseAiActionReply, normalizeActions, parseLocalCommand, looksLikeEdit, execSystemPrompt, describeLayout, pageList, MAX_RASTER_PAGES, ExecError,
  type PdfAction, type ExecResult, type Raster, type StepResult,
} from './pdfActions';
import { bytesToBase64 } from '../android';
import { extractDeadlines, exportIcsEvent } from '../utils/deadlines';
import { redactForAi } from '../utils/piiCheck';
import { t71, type K71 } from '../i18n71';
import { getLang } from '../i18n';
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
/** Session choice for page pictures; null = never asked, so an earlier approval for text only does not cover a picture. */
let aiImageSession: boolean | null = null;

export function resetAiSendConfirmationSession() {
  aiSendApprovedSession = false;
  aiImageSession = null;
}

let aiMaskPiiSession = true;

/** Displays a privacy confirmation modal with live PII auto-redaction preview before sending text to an online AI provider. */
export function confirmAiExternalSendWithRedaction(
  providerName: string,
  docTitle: string,
  docText = '',
  offerImage = false,
): Promise<{ approved: boolean; text: string; redacted: boolean; image?: boolean }> {
  const red = redactForAi(docText);
  const profile = getAiPrivacy();
  if (profile === 'local_only') { toast(t71('aiLocalOnlyBlocked'), 4500); return Promise.resolve({ approved: false, text: '', redacted: false }); }
  if (profile === 'pii_masked' && docText) return Promise.resolve({ approved: true, text: red.redacted, redacted: red.count > 0 });
  if (aiSendApprovedSession && (!offerImage || aiImageSession !== null)) {
    const useMask = aiMaskPiiSession && red.count > 0;
    return Promise.resolve({ approved: true, text: useMask ? red.redacted : docText, redacted: useMask, image: offerImage && !!aiImageSession });
  }
  return new Promise(resolve => {
    let settled = false;
    const maskCheck = h('input', {
      type: 'checkbox',
      checked: red.count > 0,
      'data-testid': 'ai-mask-pii-toggle',
    }) as HTMLInputElement;

    // a picture cannot be masked, so it starts unticked when personal data was found in the text
    const imageCheck = h('input', { type: 'checkbox', checked: red.count === 0 && profile !== 'pii_masked', 'data-testid': 'ai-send-image-toggle' }) as HTMLInputElement;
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
      resolve({ approved, text: useMask ? red.redacted : docText, redacted: useMask, image: offerImage && imageCheck.checked });
    };

    const piiSummary = red.count > 0
      ? `${t7('aiMaskDetected')} ${red.count} (IBAN: ${red.counts.iban}, Steuer-ID: ${red.counts.steuerId}, Email: ${red.counts.email}, Phone: ${red.counts.phone})`
      : '';

    const m = modal(t7('aiSendTitle'), h('div', { class: 'stack', 'data-testid': 'ai-confirm-modal' },
      h('p', { style: { margin: '0' } }, `${docTitle} → ${providerName}`),
      h('p', { class: 'ai-privacy' }, offerImage ? '🔒 ' + t71('exPrivacy') : t7('aiSendPrivacy')),
      offerImage ? h('label', { class: 'row', style: { gap: '8px', alignItems: 'center', fontSize: '13px' } }, imageCheck, t71('exImg')) : null,
      docText ? h('div', { class: 'stack', style: { gap: '6px' } },
        piiSummary ? h('div', { class: 'v6-alert warn', 'data-testid': 'ai-pii-summary' }, piiSummary) : null,
        h('label', { class: 'row', style: { gap: '8px', alignItems: 'center', fontSize: '13px' } }, maskCheck, t7('aiMaskToggle')),
        h('div', { class: 'muted', style: { fontSize: '11px' } }, t7('aiMaskPreview')),
        previewEl,
      ) : null,
      h('div', { class: 'row wrap end' },
        h('button', { class: 'btn', 'data-testid': 'ai-confirm-cancel', onclick: () => done(false) }, t7('cancel')),
        h('button', { class: 'btn', 'data-testid': 'ai-confirm-session', onclick: () => { aiSendApprovedSession = true; aiMaskPiiSession = maskCheck.checked; if (offerImage) aiImageSession = imageCheck.checked; done(true); } }, t7('aiSendSession')),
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

export const uiLangName = () => AI_LANGUAGES.find(l => l.code === getLang())!.value;
/** One question to the configured AI, with the privacy rules applied. Null when the user cancels. Throws a readable error without a key. */
export async function askConfiguredAi(title: string, question: string, context: string): Promise<string | null> {
  const s = loadAiSettings();
  if (!aiReady(s)) throw new Error(t71('aiNeedKey'));
  let text = context;
  if (s.provider !== 'local') {
    const c = await confirmAiExternalSendWithRedaction(AI_PROVIDERS[s.provider].name, title, context);
    if (!c.approved) return null;
    text = c.text;
  }
  return callAi(s.provider, s.apiKeys[s.provider] ?? '', s.model, [{ role: 'user', content: question }], text);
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
  /** Optional: lets the assistant change the open document (PDF executive mode). */
  exec?: AiExec;
}
export interface AiExec {
  pageCount: () => number;
  /** 1-based */
  currentPage: () => number;
  pageForAi: () => Promise<{ jpg: Uint8Array; raster: Raster }>;
  run: (actions: PdfAction[], onPage: (n: number, of: number) => void) => Promise<{ result: ExecResult; undo?: () => Promise<void> }>;
  print: () => Promise<void>;
  translatePdf?: (opts: { lang: string; mode?: 'overlay' | 'bilingual'; pages?: string }) => Promise<void> | void;
}
const EXEC_KEY = 'ds_ai_exec_v1';
function describeStep(s: StepResult): string {
  const p = pageList(s.pages);
  switch (s.action) {
    case 'crop_page': return t71(s.none ? 'exCropNone' : 'exCrop', { p });
    case 'remove_stain': return s.none ? t71('exStainNone', { p }) : s.color ? t71('exStain', { p, c: t71(`exc_${s.color}`) }) : t71('exStainArea', { p });
    case 'enhance_for_print': return t71('exEnhance', { p });
    case 'grayscale': return t71('exGray', { p });
    case 'rotate_page': return t71('exRotate', { p, n: s.degrees ?? 90 });
    case 'delete_pages': return t71('exDelete', { p });
    case 'extract_pages': return t71('exExtract', { p });
    case 'add_text': return t71('exText', { p });
    case 'print_pdf': return t71('exPrint');
    case 'translate_pdf': {
      const langLabel = AI_LANGUAGES.find(l => l.code === s.lang)?.label ?? (s.lang ?? '').toUpperCase();
      return s.pageSpec && s.pageSpec !== 'all'
        ? '🌐 ' + t71('exTranslatePages', { lang: langLabel, p: s.pageSpec === 'current' ? t71('trPagesCur') : s.pageSpec })
        : '🌐 ' + t71('exTranslate', { lang: langLabel });
    }
  }
}
interface PanelMessage extends AiMessage { exec?: { lines: string[]; undo?: () => Promise<void>; undone?: boolean } }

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
  const messages: PanelMessage[] = [];

  const panel = h('aside', { class: 'ai-panel', 'data-testid': 'ai-panel', style: { display: 'none' } });
  const settingsBox = h('div', { class: 'ai-settings stack', style: { display: 'none' } });
  const chatBox = h('div', { class: 'ai-chat', 'data-testid': 'ai-chat' });
  const statusLine = h('div', { class: 'ai-status muted' });
  const langSel = h('select', { class: 'ai-lang-sel', 'aria-label': t71('trLang'), 'data-testid': 'ai-lang' },
    ...AI_LANGUAGES.map(l => h('option', { value: l.value }, l.label)),
  ) as HTMLSelectElement;

  const input = h('textarea', {
    class: 'ai-input',
    rows: 2,
    placeholder: t71('apAsk'),
    'data-testid': 'ai-input',
  }) as HTMLTextAreaElement;
  const sendBtn = h('button', { class: 'btn primary ai-send', 'data-testid': 'ai-send', onclick: () => askPrompt(input.value) }, '➤') as HTMLButtonElement;

  function renderSettings() {
    const s = loadAiSettings();
    const provSel = h('select', { class: 'input', 'data-testid': 'ai-provider' },
      AI_PROVIDER_ORDER.map(id =>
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
    const urlInput = h('input', { class: 'input', type: 'url', value: s.localUrl ?? DEFAULT_LOCAL_URL, 'data-testid': 'ai-local-url' }) as HTMLInputElement;
    const urlField = h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', {}, t71('apLocalUrl')), urlInput), h('p', { class: 'muted', style: { margin: '0', fontSize: '12px' } }, t71('apLocalHint')));
    const keyField = h('label', { class: 'field' }, h('span', {}, t71('apKey')), keyInput);
    const syncProv = () => { const l = provSel.value === 'local'; urlField.style.display = l ? '' : 'none'; keyField.style.display = l ? 'none' : ''; };
    const testStatus = h('p', { class: 'muted', style: { margin: '0', fontSize: '13px' } });

    provSel.onchange = () => {
      const p = provSel.value as AiProviderId;
      const cur = loadAiSettings();
      modelInput.value = modelFor(cur, p);
      modelInput.placeholder = AI_PROVIDERS[p].defaultModel;
      keyInput.value = cur.apiKeys[p] || '';
      keyInput.placeholder = AI_PROVIDERS[p].keyPlaceholder;
      syncProv();
    };
    syncProv();

    const saveCurrent = () => {
      const cur = loadAiSettings();
      const p = provSel.value as AiProviderId;
      setProviderModel(selectProvider(cur, p), p, modelInput.value);
      if (keyInput.value.trim()) cur.apiKeys[p] = keyInput.value.trim();
      else delete cur.apiKeys[p];
      if (p === 'local') { const u = normalizeLocalUrl(urlInput.value); if (!u) throw new Error(t71('localUrlBad')); cur.localUrl = u; }
      saveAiSettings(cur);
      return cur;
    };

    settingsBox.replaceChildren(
      h('button', { class: 'btn', 'data-testid': 'ai-use-offline', onclick: () => { setSettingsOpen(false); void runOffline(); } }, '📴 ' + t71('laButton')),
      h('p', { class: 'ai-privacy' }, '🌐 ' + t71('apOnline')),
      h('label', { class: 'field' }, h('span', {}, t71('apProvider')), provSel),
      h('label', { class: 'field' }, h('span', {}, 'Model'), modelInput),
      urlField, keyField,
      testStatus,
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', 'data-testid': 'ai-save-settings', onclick: () => { try { saveCurrent(); toast(t71('saved')); setSettingsOpen(false); } catch (e) { testStatus.textContent = (e as Error).message; testStatus.className = 'error'; } } }, t71('save')),
        h('button', { class: 'btn', 'data-testid': 'ai-test-btn', onclick: async () => {
          try {
            const cur = saveCurrent();
            const key = cur.apiKeys[cur.provider] || '';
            if (!aiReady(cur)) { testStatus.textContent = t71('aiNeedKey'); testStatus.className = 'error'; return; }
            testStatus.textContent = t71('working'); testStatus.className = 'muted';
            const reply = await callAi(cur.provider, key, cur.model, [{ role: 'user', content: 'Odgovori samo sa: OK' }], undefined, { noFailover: true });
            testStatus.textContent = '✓ ' + t71('apWorks') + ' (' + AI_PROVIDERS[cur.provider].badge + '): ' + reply.slice(0, 40);
            testStatus.className = '';
          } catch (e) {
            testStatus.textContent = '✕ ' + (e as Error).message;
            testStatus.className = 'error';
          }
        } }, t71('apTest')),
        h('button', { class: 'btn', onclick: () => { const p = provSel.value as AiProviderId; clearAiKey(p); keyInput.value = ''; toast(t71('saved')); } }, t71('apDelKey')),
      ),
    );
  }

  function renderMessages() {
    if (!messages.length) {
      chatBox.replaceChildren(
        h('div', { class: 'ai-empty muted' },
          h('p', {}, t71('apEmpty')),
          h('p', { style: { fontSize: '12px' } }, '💡 ' + t71('apTip')),
        ),
      );
      return;
    }
    chatBox.replaceChildren(
      ...messages.map(m => {
        const textBox = h('div', { class: 'ai-msg-text' });
        if (m.role === 'assistant') textBox.appendChild(renderMarkdown(m.content));
        else textBox.textContent = m.content;

        if (m.exec) return h('div', { class: 'ai-msg ai-msg-assistant' }, m.content ? textBox : null, execCard(m));

        const detectedDates = m.role === 'assistant' ? extractDeadlines(m.content).slice(0, 3) : [];
        const bubble = h('div', { class: 'ai-msg ai-msg-' + m.role },
          textBox,
          m.role === 'assistant'
            ? h('div', { class: 'ai-msg-actions' },
                h('button', { class: 'ai-mini-btn', onclick: async () => {
                  if (await copyTextToClipboard(m.content)) toast(t71('copied')); else toast(t71('copyFail'));
                } }, '📋 ' + t71('copy')),
                ctx.insertText
                  ? h('button', { class: 'ai-mini-btn', onclick: () => { ctx.insertText!(m.content); toast(t71('saved')); } }, '➕ ' + t71('insert'))
                  : null,
                h('button', { class: 'ai-mini-btn', 'data-testid': 'ai-read', title: 'Čitaj naglas (offline)', onclick: async () => {
                  const tts = await import('../core/tts');
                  if (tts.isSpeaking()) { tts.stopSpeaking(); return; }
                  tts.openReadAloudBar(panel, async () => m.content, 'sr');
                } }, '🔊 Čitaj naglas'),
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

  // ---------- executive mode ----------
  const execSaved = () => { try { return localStorage.getItem(EXEC_KEY) !== '0'; } catch { return true; } };
  const execCheck = h('input', { type: 'checkbox', checked: execSaved(), 'data-testid': 'ai-exec-toggle' }) as HTMLInputElement;
  const syncExec = () => { input.placeholder = t71(ctx.exec && execCheck.checked ? 'exAsk' : 'apAsk'); };
  execCheck.onchange = () => { try { localStorage.setItem(EXEC_KEY, execCheck.checked ? '1' : '0'); } catch { /* private mode */ } syncExec(); };
  syncExec();

  function execCard(m: PanelMessage): HTMLElement {
    const e = m.exec!;
    return h('div', { class: 'ai-exec-card', 'data-testid': 'ai-exec-card' },
      h('strong', {}, '⚡ ' + t71(e.undo || e.undone ? 'exDone' : 'exMode')),
      h('ul', {}, e.lines.map(l => h('li', {}, l))),
      e.undone ? h('p', { class: 'muted', 'data-testid': 'ai-exec-undone' }, '↩️ ' + t71('exUndone')) : null,
      e.undo ? h('div', { class: 'row wrap' },
        h('button', { class: 'btn', 'data-testid': 'ai-exec-undo', disabled: busy, onclick: () => void undoExec(m) }, '↩️ ' + t71('exUndo')),
        h('button', { class: 'btn', 'data-testid': 'ai-exec-view', onclick: () => toggle(false) }, '👁 ' + t71('exView'))) : null,
    );
  }
  async function undoExec(m: PanelMessage) {
    const undo = m.exec?.undo;
    if (!undo || busy) return;
    setBusy(true); statusLine.textContent = '⏳ ' + t71('working');
    try {
      await undo();
      // later AI changes were made on top of this one, so they are gone as well
      for (const x of messages.slice(messages.indexOf(m))) if (x.exec?.undo) { x.exec.undo = undefined; x.exec.undone = true; }
      toast(t71('exUndone'));
    } catch (e) { toast((e as Error).message, 4000); }
    finally { statusLine.textContent = ''; setBusy(false); renderMessages(); }
  }
  function setBusy(on: boolean) { busy = on; sendBtn.disabled = on; }
  /** Runs validated actions and adds the result card. The caller holds the busy flag. */
  async function runActions(actions: PdfAction[], reply: string, rejected = 0) {
    statusLine.textContent = '⚡ ' + t71('working');
    try {
      const { result, undo } = await ctx.exec!.run(actions, (n, of) => { statusLine.textContent = '⚡ ' + t71('working') + ' ' + n + '/' + of; });
      const lines = result.steps.map(describeStep);
      if (rejected) lines.push(t71('exSkipped', { n: rejected }));
      if (!result.changed && !result.print && !result.translate) lines.push(t71('exNothing'));
      if (result.print) lines.push('🖨️ ' + t71('exPrint'));
      messages.push({ role: 'assistant', content: reply, exec: { lines, undo } });
      renderMessages();
      if (result.translate && ctx.exec!.translatePdf) await ctx.exec!.translatePdf(result.translate);
      if (result.print) await ctx.exec!.print();
    } catch (e) {
      console.error(e);
      const msg = e instanceof ExecError ? t71(e.code === 'tooMany' ? 'exTooMany' : 'exNeedPage', { n: MAX_RASTER_PAGES }) : t71('exFail', { msg: (e as Error).message });
      messages.push({ role: 'assistant', content: '⚠️ ' + msg });
    }
  }

  async function askPrompt(rawPrompt: string, forceAi = false) {
    const prompt = rawPrompt.trim();
    if (!prompt || busy) return;
    const exec = !forceAi && execCheck.checked ? ctx.exec : undefined;
    if (exec) {
      // common commands need no AI: nothing leaves the device and no key is required
      const local = parseLocalCommand(prompt, { total: exec.pageCount(), current: exec.currentPage() });
      if (local) {
        setBusy(true); input.value = '';
        messages.push({ role: 'user', content: prompt }); renderMessages();
        try { await runActions(local, ''); } finally { statusLine.textContent = ''; setBusy(false); renderMessages(); }
        return;
      }
      if (offlineCheck.checked && looksLikeEdit(prompt)) {
        input.value = '';
        messages.push({ role: 'user', content: prompt }, { role: 'assistant', content: t71('exHint') }); renderMessages();
        return;
      }
    }
    if (offlineCheck.checked && !forceAi) { input.value = ''; await runOffline(prompt); return; }
    const s = loadAiSettings();
    const key = s.apiKeys[s.provider] || '';
    if (!aiReady(s)) {
      setSettingsOpen(true);
      toast(t71('aiNeedKey'), 4000);
      return;
    }
    const rawDocText = await ctx.getDocumentText();
    const confirmRes = s.provider === 'local' ? { approved: true, text: rawDocText, image: modelSeesImages(s.provider, s.model) } : await confirmAiExternalSendWithRedaction(AI_PROVIDERS[s.provider].name, ctx.title(), rawDocText, !!exec && modelSeesImages(s.provider, s.model));
    if (!confirmRes.approved) return;
    if (busy) return;

    setBusy(true);
    input.value = '';
    messages.push({ role: 'user', content: prompt });
    renderMessages();
    statusLine.textContent = '⏳ ' + AI_PROVIDERS[s.provider].badge + '…';
    try {
      if (exec) {
        const scope = { total: exec.pageCount(), current: exec.currentPage() };
        const shot = await exec.pageForAi();
        // result cards may have no text of their own; services reject empty messages
        const history = messages.slice(-8).map(m => ({ role: m.role, content: m.content || m.exec?.lines.join('\n') || '…' }));
        const ask = (x: AiExtra) => callAi(s.provider, key, s.model, history, confirmRes.text, x);
        const extra: AiExtra = { json: true, system: execSystemPrompt(scope, describeLayout(shot.raster), !!confirmRes.image), ...(confirmRes.image ? { imageJpg: bytesToBase64(shot.jpg) } : {}) };
        const answer = parseAiActionReply(await ask(extra).catch(e => {
          // a model that turns out not to accept pictures still gets the measured layout
          if (extra.imageJpg && /image|vision|multimodal|modalit/i.test((e as Error).message)) return ask({ ...extra, imageJpg: undefined });
          throw e;
        }));
        const { actions, rejected } = normalizeActions(answer.actions, scope);
        if (actions.length) await runActions(actions, answer.reply, rejected);
        else if (rejected || answer.broken) messages.push({ role: 'assistant', content: '⚠️ ' + t71('exBad') });
        else messages.push({ role: 'assistant', content: answer.reply });
      } else {
        const reply = await callAi(s.provider, key, s.model, messages.slice(-8).map(m => ({ role: m.role, content: m.content || m.exec?.lines.join('\n') || '…' })), confirmRes.text);
        messages.push({ role: 'assistant', content: reply });
      }
      statusLine.textContent = '';
    } catch (e) {
      messages.push({ role: 'assistant', content: '⚠️ ' + (e as Error).message });
      statusLine.textContent = '';
    } finally {
      setBusy(false);
      renderMessages();
    }
  }

  /** Built-in assistant: runs on this device, no key, no download, no network. */
  async function runOffline(question?: string) {
    if (busy) return;
    const L = await import('./localAi');
    const text = await ctx.getDocumentText();
    const q = (s: string) => '> ' + s.replace(/\s+/g, ' ');
    let out: string;
    if (!text.trim()) out = t71('noText');
    else if (question) {
      const a = L.answerOffline(question, text);
      out = a ? t71('laFound') + '\n\n' + a.quotes.map(q).join('\n\n') : t71('laNotFound');
    } else {
      const a = L.analyzeDocumentOffline(text, ctx.title());
      const f = a.facts;
      out = '**' + t71('docType') + ':** ' + t71(('dt_' + a.docType) as K71)
        + (f.amounts.length ? '\n\n**' + t71('amount') + '**\n' + f.amounts.slice(0, 6).map(x => '- ' + (x.label ? x.label + ': ' : '') + x.value.toFixed(2) + ' €').join('\n') : '')
        + (f.deadlines.length ? '\n\n**' + t71('deadlines') + '**\n' + f.deadlines.slice(0, 5).map(x => '- ' + x.displayDate + ': ' + x.context.replace(/\s+/g, ' ')).join('\n') : '')
        + (f.refs.length || f.ibans.length ? '\n\n**' + t71('refNo') + '**\n' + [...f.refs.map(x => '- ' + x.label + ': ' + x.value), ...f.ibans.map(x => '- IBAN: ' + x)].join('\n') : '')
        + '\n\n**' + t71('exSummary') + '**\n\n' + a.summary.map(q).join('\n\n');
    }
    messages.push({ role: 'user', content: '📴 ' + (question ?? t71('laButton')) }, { role: 'assistant', content: out + '\n\n' + t71('offlineNote') });
    renderMessages();
  }
  const offlineCheck = h('input', { type: 'checkbox', checked: !aiReady(loadAiSettings()) || getAiPrivacy() === 'local_only', 'data-testid': 'ai-offline-mode' }) as HTMLInputElement;

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); askPrompt(input.value); }
  });

  const quickBar = h('div', { class: 'ai-quick' },
    ctx.exec ? h('label', { class: 'ai-chip ai-exec-chip', title: t71('exModeHint') }, execCheck, ' ⚡ ' + t71('exMode')) : null,
    h('button', { class: 'ai-chip', 'data-testid': 'ai-offline-analyze', onclick: () => void runOffline() }, '📴 ' + t71('laButton')),
    h('label', { class: 'ai-chip', title: t71('laMode') }, offlineCheck, ' ' + t71('laMode')),
    h('button', { class: 'ai-chip', 'data-testid': 'ai-summarize', onclick: () => askPrompt('Sažmi ovaj dokument jasno i pregledno u nekoliko pasusa.', true) }, '📝 ' + t71('apSum')),
    h('button', { class: 'ai-chip', 'data-testid': 'ai-letter-deadlines', onclick: () => askPrompt(OFFICIAL_LETTER_PROMPT, true) }, '📬 ' + t71('apLetter')),
    h('button', { class: 'ai-chip', 'data-testid': 'ai-keypoints', onclick: () => askPrompt('Izvuci najvažnije ključne tačke, datume, iznose i akcione korake iz ovog dokumenta.', true) }, '🎯 ' + t71('apKeys')),
    h('div', { class: 'ai-translate-wrap' },
      h('button', { class: 'ai-chip', 'data-testid': 'ai-translate', onclick: () => askPrompt('Prevedi sadržaj ovog dokumenta na ' + langSel.value + ', čuvajući strukturu i značenje.', true) }, '🌐 ' + t71('apTr')),
      langSel,
    ),
  );

  panel.append(
    h('div', { class: 'ai-head' },
      h('strong', {}, '✨ ' + t71('apTitle')),
      h('div', { class: 'row' },
        h('button', { class: 'icon-btn', title: t71('apShareGrok'), onclick: () => triggerSendToGrokBot(ctx) }, '🤖'),
        h('button', { class: 'icon-btn', title: t71('apSettings'), 'data-testid': 'ai-settings-btn', onclick: () => {
          setSettingsOpen(!showSettings);
        } }, '⚙️'),
        h('button', { class: 'icon-btn', title: t71('close'), onclick: () => toggle(false) }, '✕'),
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
      if (!aiReady(s)) {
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
    title: t71('apShareGrok'),
    'data-testid': 'send-grok-bot',
    onclick: () => triggerSendToGrokBot(ctx),
  }, '🤖 Grok Bot');

  const aiBtn = h('button', {
    class: 'btn ai-top-btn',
    title: t71('apTitle'),
    'data-testid': 'ai-panel-btn',
    onclick: () => toggle(),
  }, '✨ AI');

  return {
    buttons: [grokBtn, aiBtn],
    dispose: () => { panel.remove(); root.classList.remove('ai-open'); },
  };
}
