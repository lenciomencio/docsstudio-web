import { h, choose, toast } from '../ui';
import { renderMarkdown } from './md';
import {
  AI_PROVIDERS, AiMessage, AiProviderId,
  loadAiSettings, saveAiSettings, clearAiKey,
  callAi, shareTextToGrokBot, shareFileToGrokBot, OFFICIAL_LETTER_PROMPT, buildLetterDeadlinePrompt,
} from './ai';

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
    h('option', { value: "srpski (ijekavica, latinica)" }, "SR · Srpski (latinica)"),
    h('option', { value: "srpski (ćirilica)" }, "СР · Српски (ћирилица)"),
    h('option', { value: "bosanski" }, "BS · Bosanski"),
    h('option', { value: "hrvatski" }, "HR · Hrvatski"),
    h('option', { value: "njemački (Deutsch)" }, "DE · Deutsch"),
    h('option', { value: "engleski (English)" }, "EN · English"),
    h('option', { value: "francuski (Français)" }, "FR · Français"),
    h('option', { value: "španski (Español)" }, "ES · Español"),
    h('option', { value: "italijanski (Italiano)" }, "IT · Italiano"),
    h('option', { value: "turski (Türkçe)" }, "TR · Türkçe"),
    h('option', { value: "arapski (العربية)" }, "AR · العربية"),
    h('option', { value: "ruski (Русский)" }, "RU · Русский"),
    h('option', { value: "poljski (Polski)" }, "PL · Polski"),
    h('option', { value: "ukrajinski (Українська)" }, "UK · Українська"),
    h('option', { value: "holandski (Nederlands)" }, "NL · Nederlands"),
    h('option', { value: "portugalski (Português)" }, "PT · Português"),
    h('option', { value: "slovenački (Slovenščina)" }, "SL · Slovenščina"),
    h('option', { value: "albanski (Shqip)" }, "SQ · Shqip"),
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
      h('p', { class: 'ai-privacy' }, '🔒 Ključ se čuva samo lokalno na ovom uređaju (nikad se ne šalje na server niti sinhronizuje na Google Drive).'),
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
          h('p', { style: { fontSize: '12.5px' } }, 'Za 100% besplatnu pomoć bez ključeva, dodirni „🤖 Pošalji Grok Botu“.'),
        ),
      );
      return;
    }
    chatBox.replaceChildren(
      ...messages.map(m => {
        const bubble = h('div', { class: 'ai-msg ai-msg-' + m.role },
          h('div', { class: 'ai-msg-text' }, m.role === 'assistant' ? renderMarkdown(m.content) : m.content),
          m.role === 'assistant'
            ? h('div', { class: 'ai-msg-actions' },
                h('button', { class: 'ai-mini-btn', onclick: async () => {
                  try { await navigator.clipboard.writeText(m.content); toast('Odgovor kopiran ✓'); } catch { toast('Kopiranje nije uspjelo'); }
                } }, '📋 Kopiraj'),
                ctx.insertText
                  ? h('button', { class: 'ai-mini-btn', onclick: () => { ctx.insertText!(m.content); toast('Ubačeno u dokument ✓'); } }, '➕ Ubaci u dokument')
                  : null,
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
    busy = true;
    sendBtn.disabled = true;
    input.value = '';
    messages.push({ role: 'user', content: prompt });
    renderMessages();
    statusLine.textContent = '⏳ ' + AI_PROVIDERS[s.provider].badge + ' razmišlja…';
    try {
      const docText = await ctx.getDocumentText();
      const reply = await callAi(s.provider, key, s.model, messages.slice(-8), docText);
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
