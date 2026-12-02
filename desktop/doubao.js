"use strict";

/** Helpers injected into the official Doubao chat page. */

const HELPERS = `
  const visible = (el) => {
    if (!el) return false;
    const s = window.getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  };
  const textOf = (el) =>
    ((el && (el.getAttribute("aria-label") || el.innerText || el.textContent)) || "")
      .replace(/\s+/g, " ")
      .trim();
  const composer = () => {
    const selectors = '[contenteditable], [contenteditable="true"], [contenteditable="plaintext-only"], textarea, [role="textbox"]';
    let nodes = [...document.querySelectorAll(selectors)].filter(visible);
    if (!nodes.length) {
      const placeholder = [...document.querySelectorAll("textarea, [role='textbox'] p, [role='textbox'] div, [class*='input'] p, [class*='composer'] p, [class*='input'] div")].find((n) =>
        visible(n) && /发消息|按住语音|按住空格|输入消息|Ask anything|Send a message/i.test(textOf(n))
      );
      if (placeholder) {
        const nearby = placeholder.closest('[role="textbox"], [contenteditable], textarea') || placeholder;
        nodes = [nearby];
      }
    }
    if (!nodes.length) return null;
    nodes.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
    return nodes[0];
  };
  const composerRoot = (el) => {
    if (!el) return null;
    const inputRect = el.getBoundingClientRect();
    let node = el.parentElement;
    for (let i = 0; i < 12 && node && node !== document.body; i += 1) {
      const r = node.getBoundingClientRect();
      if (r.height >= 90 && r.width >= inputRect.width * 0.7 && r.top <= inputRect.top - 36) return node;
      node = node.parentElement;
    }
    return (
      el.closest("form") ||
      el.closest('[class*="composer"]') ||
      el.closest('[class*="input"]') ||
      (el.parentElement && el.parentElement.parentElement) ||
      el.parentElement
    );
  };
  const allImages = () => {
    const acc = [];
    const walk = (root) => {
      if (!root || !root.querySelectorAll) return;
      acc.push(...root.querySelectorAll("img"));
      for (const n of root.querySelectorAll("*")) {
        if (n.shadowRoot) walk(n.shadowRoot);
      }
    };
    walk(document);
    return acc;
  };
  const attachmentInfo = () => {
    const el = composer();
    const area = el
      ? el.getBoundingClientRect()
      : { top: window.innerHeight - 200, bottom: window.innerHeight, left: 200, width: 600 };
    const imgs = allImages().filter((img) => {
      if (!visible(img)) return false;
      const src = img.currentSrc || img.src || "";
      if (!src || src.startsWith("data:image/svg")) return false;
      const r = img.getBoundingClientRect();
      if (r.width < 28 || r.height < 28) return false;
      const cls = String(img.className || "");
      if (r.width <= 40 && r.height <= 40 && (/rounded-full/.test(cls) || /user-avatar|passport/.test(src))) return false;
      if (r.left < area.left - 80 || r.left > area.left + Math.max(area.width || 0, 200) + 40) return false;
      if (r.top < area.top - 280 || r.bottom > area.bottom + 80) return false;
      return true;
    });
    const scope = (el && composerRoot(el)) || document.body;
    const percents = [...scope.querySelectorAll("span, div, p, label, strong, b")]
      .filter((n) => visible(n) && n.children.length <= 3 && /^\\d{1,3}%$/.test(textOf(n)))
      .map((n) => Number(textOf(n).replace("%", "")))
      .filter((n) => n >= 0 && n <= 100);
    const percent = percents.length ? Math.max(...percents) : null;
    const text = textOf(scope).slice(0, 2000);
    const uploading = /上传中|正在上传|传输中/.test(text) || (percent != null && percent < 100);
    return { attached: imgs.length > 0, uploading: !!uploading, percent, ready: imgs.length > 0 && !uploading, count: imgs.length };
  };
  const imageRole = (img) => {
    let node = img;
    for (let i = 0; i < 16 && node && node !== document.body; i += 1) {
      const cls = String(node.className || node.getAttribute("class") || "");
      const attrs = [
        node.getAttribute("data-role"),
        node.getAttribute("data-message-author-role"),
        node.getAttribute("data-author-role"),
        node.getAttribute("data-author"),
        node.getAttribute("aria-label"),
      ].filter(Boolean).join(" ");
      const blob = (cls + " " + attrs).toLowerCase();
      if (/(assistant-message|bot-message|ai-message|agent-message|from-assistant|role-assistant)/.test(blob)) return "assistant";
      if (/(user-message|human-message|self-message|from-user|is-user|message-user|role-user)/.test(blob)) return "user";
      node = node.parentElement;
    }
    return "";
  };
  const collectNewImages = (previous, minWidth) => {
    const el = composer();
    const composerArea = el && composerRoot(el);
    const images = allImages()
      .filter((img) => visible(img) && (!composerArea || !composerArea.contains(img)))
      .map((img) => ({
        src: img.currentSrc || img.src || "",
        w: img.naturalWidth || 0,
        h: img.naturalHeight || 0,
        complete: !!img.complete,
        role: imageRole(img),
      }))
      .filter((x) => {
        if (!x.src || !x.complete || x.src.startsWith("data:image/svg") || previous.has(x.src)) return false;
        if (x.role === "user") return false;
        return Math.max(x.w, x.h) >= minWidth && Math.min(x.w, x.h) >= 500;
      });
    images.sort((a, b) => b.w * b.h - a.w * a.h);
    const preferred = images.filter((x) => x.role === "assistant");
    const pool = preferred.length ? preferred : images;
    pool.sort((a, b) => {
      if (a.role === "assistant" && b.role !== "assistant") return -1;
      if (b.role === "assistant" && a.role !== "assistant") return 1;
      return 0;
    });
    return pool;
  };
  const isThinking = () => {
    const bodyText = ((document.body && (document.body.innerText || document.body.textContent)) || "").replace(/\\s+/g, " ").slice(0, 4000);
    if (/正在生成|生成中|思考中|正在思考|请稍候|正在回复/.test(bodyText)) return true;
    if (document.querySelector('[aria-busy="true"]')) return true;
    const el = composer();
    const composerArea = el && composerRoot(el);
    const nodes = [...document.querySelectorAll("span, div, p, i, em, ul, ol, li")];
    for (const n of nodes) {
      if (!visible(n)) continue;
      if (composerArea && composerArea.contains(n)) continue;
      const cls = String(n.className || n.getAttribute("class") || "").toLowerCase();
      const label = String(n.getAttribute("aria-label") || "").toLowerCase();
      if (/(typing|thinking|loading|generating|streaming)/.test(cls + " " + label) && !/(upload|composer|input)/.test(cls)) return true;
      const t = textOf(n);
      if (/^(•{2,}|·{2,}|\\.{3,}|…|●{2,}|○{2,}|⚫{2,})$/.test(t)) return true;
    }
    for (const n of nodes) {
      if (!visible(n)) continue;
      if (composerArea && composerArea.contains(n)) continue;
      const kids = [...n.children].filter(visible);
      if (kids.length !== 3) continue;
      const smallDots = kids.every((k) => {
        const r = k.getBoundingClientRect();
        return r.width <= 16 && r.height <= 16 && r.width >= 2 && r.height >= 2;
      });
      if (!smallDots) continue;
      const texts = kids.map(textOf).join("");
      if (!texts || /^(•|·|\\.|●|○|⚫)+$/.test(texts)) return true;
    }
    return false;
  };
`;

function run(body) {
  return `(() => { ${HELPERS}\n${body}\n })()`;
}

function inspectLogin() {
  // Keep this script tiny and independent of composer() so it cannot time out
  // on Doubao's large DOM.
  return `(() => {
    const url = location.href;
    const title = document.title || "";
    const text = ((document.body && (document.body.textContent || document.body.innerText)) || "").replace(/\s+/g, " ").slice(0, 3000);
    const hasChatChrome = /新对话|新工作任务|工作台|定时任务|发消息或按住|插件.?技能|资料库|有什么我能帮你/.test(text);
    const onPassport = /passport|login|sso/i.test(url) && !/\/chat/i.test(url);
    return {
      url,
      title,
      hasComposer: hasChatChrome,
      hasChatChrome,
      onPassport,
      loggedIn: hasChatChrome && !onPassport,
      needsLogin: onPassport || !hasChatChrome,
    };
  })()`;
}

function clickNewChat() {
  return run(`
    const nodes = [...document.querySelectorAll('button, a, div[role="button"], span[role="button"]')];
    const el = nodes.find((n) => {
      if (!visible(n)) return false;
      const t = textOf(n);
      return /^(新对话|新建对话|New chat|New conversation)$/i.test(t) || /新对话/.test(n.getAttribute("aria-label") || "");
    });
    if (!el) return false;
    el.click();
    return true;
  `);
}

function focusComposer() {
  return run(`
    const el = composer();
    if (!el) return false;
    el.scrollIntoView({ block: "end" });
    el.focus();
    el.click();
    return true;
  `);
}

function insertPrompt(text) {
  const payload = JSON.stringify(text);
  return run(`
    const text = ${payload};
    const el = composer();
    if (!el) return false;
    el.focus();
    const current = (el.isContentEditable ? el.innerText : el.value || "").trim();
    if (current.includes(text)) return true;
    if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const prefix = current ? "\n" : "";
      if (!document.execCommand("insertText", false, prefix + text)) {
        el.append(prefix + text);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      }
    } else {
      const proto = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
      if (proto && proto.set) proto.set.call(el, current ? current + "\n" + text : text);
      else el.value = current ? current + "\n" + text : text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return true;
  `);
}

function hasAttachment() {
  return run(`
    return !!attachmentInfo().attached;
  `);
}
function clickSend() {
  return run(`
    const labels = new Set(["发送", "Send"]);
    const buttons = [...document.querySelectorAll("button")].filter(visible);
    const named = buttons.find((b) => labels.has(textOf(b)) && !b.disabled);
    if (named) {
      named.click();
      return "named";
    }
    const el = composer();
    const root = composerRoot(el);
    if (root) {
      const local = [...root.querySelectorAll("button")].filter((b) => visible(b) && !b.disabled);
      if (local.length) {
        local[local.length - 1].click();
        return "icon";
      }
    }
    return "";
  `);
}

function listContentImages() {
  return run(`
    return [...document.querySelectorAll("img")].map((img) => ({
      src: img.currentSrc || img.src || "",
      w: img.naturalWidth || 0,
      h: img.naturalHeight || 0,
      complete: !!img.complete,
      alt: img.alt || "",
    })).filter((x) => x.src && !x.src.startsWith("data:image/svg"));
  `);
}

function imageToDataUrl(src) {
  const payload = JSON.stringify(src);
  return run(`
    const src = ${payload};
    const img = [...document.querySelectorAll("img")].find((i) => (i.currentSrc || i.src) === src);
    if (!img) return null;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return canvas.toDataURL("image/png");
    } catch (err) {
      return { error: String(err), src };
    }
  `);
}

function pickBestNewImage(previousSrcs, minWidth) {
  const prev = JSON.stringify(previousSrcs || []);
  const min = Number(minWidth) || 800;
  return run(`
    const previous = new Set(${prev});
    return collectNewImages(previous, ${min});
  `);
}

function uploadStatus() {
  return run(`
    return attachmentInfo();
  `);
}
function generationStatus(previousSrcs, minWidth) {
  const prev = JSON.stringify(previousSrcs || []);
  const min = Number(minWidth) || 800;
  return run(`
    const previous = new Set(${prev});
    const thinking = isThinking();
    const images = collectNewImages(previous, ${min});
    return {
      thinking,
      replied: images.length > 0,
      ready: images.length > 0 && !thinking,
      image: images[0] || null,
      images,
    };
  `);
}

module.exports = {
  inspectLogin,
  clickNewChat,
  focusComposer,
  insertPrompt,
  hasAttachment,
  clickSend,
  listContentImages,
  imageToDataUrl,
  pickBestNewImage,
  uploadStatus,
  generationStatus,
};
