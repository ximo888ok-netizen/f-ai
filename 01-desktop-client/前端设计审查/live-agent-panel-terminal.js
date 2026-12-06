import { Terminal } from './vendor-terminal/xterm.js';
import { FitAddon } from './vendor-terminal/addon-fit.js';

export function mountPanelTerminal(container, ctx, thread, signal) {
  const bridge = window.__faiProjectPanel === true && window.chrome?.webview;
  const root = document.createElement('div');
  root.className = 'agent-panel-terminal';
  root.innerHTML = '<div class="agent-terminal-toolbar">' +
    '<p class="agent-panel-project-note" role="status"></p>' +
    '<button type="button" class="smallbtn" data-terminal-start hidden>重新启动 CMD</button>' +
    '<button type="button" class="smallbtn" data-terminal-stop hidden>结束会话</button></div>' +
    '<div class="agent-terminal-screen" hidden></div>';
  container.replaceChildren(root);
  const status = root.querySelector('[role=status]');
  const screen = root.querySelector('.agent-terminal-screen');
  const startButton = root.querySelector('[data-terminal-start]');
  const stopButton = root.querySelector('[data-terminal-stop]');
  if (!bridge) {
    status.textContent = '请在 Windows 桌面端的本机工作台使用 CMD 终端。';
    return;
  }

  const scope = [ctx.workspace.id, ctx.account.id, thread.projectId ? 'project' : 'chat', thread.projectId || thread.id].join('/');
  let terminal, fit, session, pendingInput = '', sending = false, active = false, started = false, openOnMount = true;
  const post = (action, fields = {}) => bridge.postMessage('panel-terminal:' + JSON.stringify({ action, id: session, ...fields }));
  const observer = new ResizeObserver(() => {
    if (openOnMount && root.clientWidth > 0) start();
    if (screen.clientWidth && screen.clientHeight) fit?.fit();
  });
  observer.observe(root);
  observer.observe(screen);
  function controls(inUse) {
    active = inUse;
    startButton.hidden = inUse;
    stopButton.hidden = !inUse;
    stopButton.disabled = false;
  }
  function writeInput() {
    if (sending || !started || !pendingInput || !session) return;
    const data = pendingInput.slice(0, 8192);
    pendingInput = pendingInput.slice(data.length);
    sending = true;
    post('input', { data });
  }
  function start() {
    if (active || signal.aborted) return;
    openOnMount = false;
    terminal?.dispose();
    pendingInput = '';
    sending = started = false;
    screen.hidden = false;
    terminal = new Terminal({ cursorBlink: true, scrollback: 3000, screenReaderMode: true,
      fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 13,
      theme: { background: '#17212d', foreground: '#e9eff6', cursor: '#c6e1f2', selectionBackground: '#38526d' } });
    fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(screen);
    // Terminal output cannot open links or control the local clipboard.
    for (const code of [8, 52]) terminal.parser.registerOscHandler(code, () => true);
    fit.fit();
    session = crypto.randomUUID();
    controls(true);
    status.textContent = '正在启动 CMD…';
    terminal.onResize(({ cols, rows }) => { if (started) post('resize', { columns: cols, rows }); });
    terminal.onData(data => {
      if (!started) return;
      if (pendingInput.length + data.length > 262144) { status.textContent = '输入队列已满，请稍后重试。'; return; }
      pendingInput += data;
      writeInput();
    });
    post('start', { scope, columns: Math.min(500, terminal.cols), rows: Math.min(300, terminal.rows) });
  }
  startButton.onclick = start;
  stopButton.onclick = () => {
    post('close');
    started = false;
    stopButton.disabled = true;
    status.textContent = '正在结束 CMD 会话…';
  };
  const receive = ({ data: reply }) => {
    if (!session || reply?.panelTerminal !== session) return;
    const { state, data } = reply;
    if (state === 'started') {
      started = true;
      status.textContent = 'CMD · ' + data;
      status.title = data;
      post('resize', { columns: terminal.cols, rows: terminal.rows });
      if (container.isConnected) terminal.focus();
    } else if (state === 'output') terminal.write(Uint8Array.from(atob(data), char => char.charCodeAt(0)));
    else if (state === 'input') { sending = false; writeInput(); }
    else if (state === 'closed' || state === 'error') {
      const hadSession = started;
      session = null;
      started = false;
      controls(false);
      status.textContent = data;
      status.removeAttribute('title');
      if (!hadSession) { terminal.dispose(); terminal = fit = null; screen.hidden = true; }
    }
  };
  bridge.addEventListener('message', receive);
  signal.addEventListener('abort', () => {
    if (session) post('close');
    bridge.removeEventListener('message', receive);
    observer.disconnect();
    terminal?.dispose();
  }, { once: true });
}
