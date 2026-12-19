(() => {
  const panel = document.createElement("section");
  panel.className = "panel";
  panel.innerHTML = '<h2>시그 금액 제한</h2><form class="stack"><label>최소 송출 금액 (만원)<input type="number" min="1" step="1" required value="1"></label><div class="actions"><button type="submit">제한 선언</button><button type="button" class="secondary">제한 해제</button></div><p role="status" aria-live="polite"></p></form>';
  const anchor = document.querySelector("#mainTabs") || document.querySelector("header.topbar");
  if (!anchor) return;
  anchor.after(panel);
  const form = panel.querySelector("form"), input = panel.querySelector("input"),
    disable = panel.querySelector("button[type=button]"), status = panel.querySelector("[role=status]");
  const declared = document.createElement('p');
  declared.className = 'hint';
  status.after(declared);
  let current = { enabled: false, manwon: 1 }, dirty = false, busy = false;
  function render() {
    status.textContent = current.enabled ? "시그 금액 제한: " + current.manwon + "만원 이상" : "시그 금액 제한 해제 상태";
    declared.textContent = '마지막 제한 선언 시각: ' + (current.declaredAt
      ? new Date(current.declaredAt).toLocaleString('ko-KR', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false })
      : '기록 없음');
    disable.disabled = busy || !current.enabled;
    form.querySelector("button[type=submit]").disabled = busy;
    if (!dirty) input.value = current.manwon;
  }
  document.addEventListener("hud-state", e => { current = e.detail.sigLimit || current; render(); });
  input.addEventListener("input", () => { dirty = true; });
  async function save(enabled) {
    const manwon = enabled ? Number(input.value) : current.manwon;
    if (!Number.isSafeInteger(manwon) || manwon < 1 || !Number.isSafeInteger(manwon * 10000)) { status.textContent = "1 이상의 정수 만원 단위로 입력하세요."; return; }
    if (busy) return;
    busy = true; render();
    try {
      const result = await HUD.api("/api/sig-limit", { method: "PUT", body: JSON.stringify({ enabled, manwon }) });
      current = result.sigLimit; dirty = false; busy = false; render();
    } catch (error) { busy = false; render(); status.textContent = error.message; }
  }
  form.addEventListener("submit", e => { e.preventDefault(); save(true); });
  disable.addEventListener("click", () => save(false));
  render();
})();
