/**
 * Renders borderless, theme-synced, auto-sizing HTML documents for rich agent
 * thread replies (`tsx` and arbitrary `html`).
 */
import {
  ThemeConfigSchema,
  escapeInlineStyleCss,
} from "@ryansaxe/pair-protocol";
import {
  buildVendorImportMap,
  composeHtmlDocument,
  formatPageThemeCss,
  vendorAssetUrl,
} from "../document-shell.ts";
import { escapeJsonForScript } from "../http-utils.ts";

export type ReplyTheme = "light" | "dark";

const DEFAULT_REPLY_THEME_CSS = formatPageThemeCss(ThemeConfigSchema.parse({}));

function formatReplyTokensTag(userKitCss?: string): string {
  const css = userKitCss?.trim() ? userKitCss : DEFAULT_REPLY_THEME_CSS;
  return `<style data-pair-reply-tokens="1">${escapeInlineStyleCss(css)}</style>`;
}

function formatReplyTailwindTag(tailwindCss?: string): string {
  const css = tailwindCss?.trim();
  return css
    ? `<style id="__pair_tw__">${escapeInlineStyleCss(css)}</style>`
    : "";
}

const REPLY_BASE_STYLE = `@layer base {
:root{--reply-bg-soft:color-mix(in srgb,var(--foreground) 6%,transparent);--reply-page:var(--page)}
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:transparent!important;color:var(--foreground);font-family:var(--sans);font-size:13px;line-height:1.5;overflow:hidden;touch-action:pan-y;-webkit-font-smoothing:antialiased}
#__pair_reply_root__{display:flex;flex-direction:column;gap:8px;min-width:0;width:100%;touch-action:pan-y}
#__pair_reply_root__ .pk-page{max-width:none;margin:0;padding:0}
#__pair_reply_root__ p{margin:0}
#__pair_reply_root__ h3,#__pair_reply_root__ h4{margin:4px 0 0;font-size:13px;font-weight:600}
#__pair_reply_root__ pre{margin:0;padding:8px 10px;border-radius:8px;background:var(--reply-page);border:1px solid var(--border);font:12px/1.45 ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;overflow-x:auto;-webkit-overflow-scrolling:touch;touch-action:pan-x pan-y}
#__pair_reply_root__ pre code{padding:0;background:none}
#__pair_reply_root__ .pair-reply-table-wrap,#__pair_reply_root__ .pk-table-wrap{display:block;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;touch-action:pan-x pan-y;border:1px solid var(--border);border-radius:10px}
#__pair_reply_root__ table{display:block;width:max-content;min-width:100%;max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;touch-action:pan-x pan-y;border-collapse:collapse;font-size:12px;line-height:1.4;border:1px solid var(--border);border-radius:10px}
#__pair_reply_root__ .pair-reply-table-wrap>table,#__pair_reply_root__ .pk-table-wrap>table{display:table;max-width:none;overflow-x:visible;border:0;border-radius:0}
#__pair_reply_root__ th,#__pair_reply_root__ td{padding:7px 10px;text-align:left;border-bottom:1px solid var(--border);vertical-align:top}
#__pair_reply_root__ th{font-weight:600;font-size:11.5px;color:var(--muted-foreground);background:var(--reply-bg-soft);white-space:nowrap}
#__pair_reply_root__ tr:last-child td{border-bottom:0}
#__pair_reply_root__ details{border:1px solid var(--border);border-radius:8px;padding:6px 10px;background:var(--reply-page)}
#__pair_reply_root__ details summary{cursor:pointer;font-size:12px;font-weight:500;color:var(--muted-foreground);user-select:none}
#__pair_reply_root__ details[open] summary{margin-bottom:6px;color:var(--foreground)}
#__pair_reply_root__ a[href]{color:var(--primary);text-decoration:underline;text-underline-offset:2px}
#__pair_reply_root__ img,#__pair_reply_root__ svg,#__pair_reply_root__ video{max-width:100%;height:auto}
#__pair_reply_root__ img:not(a img):not(button img):not([data-no-zoom]){cursor:zoom-in}
}`.trim();

function buildResizeAndThemeScript(
  frameId: string,
  wrapTables = false,
): string {
  const safeFrameId = escapeJsonForScript(frameId);
  const wrapHelper = wrapTables
    ? `if(root){for(const t of root.querySelectorAll("table")){if(t.closest(".pair-reply-table-wrap,.pk-table-wrap")||(t.parentElement&&t.parentElement.closest("table")))continue;const w=document.createElement("div");w.className="pair-reply-table-wrap";t.parentNode.insertBefore(w,t);w.appendChild(t);}}`
    : "";
  return `<script>(function(){
const frameId=${safeFrameId};
const root=document.getElementById("__pair_reply_root__")||document.body;
let lastHeight=0,lastInteractionAt=0,initialReported=false;
${wrapHelper}
const markInteraction=()=>{lastInteractionAt=Date.now();};
function reportHeight(force,cause){
  if(!root)return;
  const h=Math.ceil(Math.max(root.getBoundingClientRect().height,root.scrollHeight));
  if(h>0&&(force===true||Math.abs(h-lastHeight)>=1)){
    lastHeight=h;
    const msg={type:"pair-reply-height",frameId,height:h};
    if(cause==="reader"||(lastInteractionAt>0&&Date.now()-lastInteractionAt<600))msg.cause="reader";
    window.parent.postMessage(msg,"*");
  }
}
const measureChange=()=>{if(initialReported)reportHeight(false);};
const revealInitial=()=>{if(initialReported)return;initialReported=true;reportHeight(true);};
window.addEventListener("message",function(ev){
  const d=ev.data;if(!d||typeof d!=="object")return;
  if(d.type==="pair-reply-theme"){
    if(d.theme==="light"||d.theme==="dark"){document.documentElement.dataset.theme=d.theme;document.documentElement.style.colorScheme=d.theme;}
    if(typeof d.themeCss==="string"&&d.themeCss.trim()){
      let el=document.querySelector('style[data-pair-reply-tokens="1"]');
      if(!el){el=document.createElement("style");el.setAttribute("data-pair-reply-tokens","1");document.head.appendChild(el);}
      el.textContent=d.themeCss;
    }
  }else if(d.type==="pair-reply-measure"){reportHeight(true);}
});
function primeVideo(v){
  if(!(v instanceof HTMLVideoElement)||v.dataset.pairPrimed)return;
  v.dataset.pairPrimed="1";v.playsInline=true;
  if(!v.getAttribute("preload")||v.preload==="none")v.preload="metadata";
  if(!v.poster){
    const addFrag=(el)=>{const r=el.getAttribute("src");if(r&&!r.includes("#")&&!r.startsWith("data:")&&!r.startsWith("blob:"))el.setAttribute("src",r+"#t=0.001");};
    addFrag(v);for(const s of v.querySelectorAll("source[src]"))addFrag(s);
    v.addEventListener("loadedmetadata",function(){if(v.paused&&v.currentTime===0&&v.duration>0.01){try{v.currentTime=0.001;}catch{}}measureChange();},{once:true});
  }
}
const primeAllVideos=()=>{if(root)for(const v of root.querySelectorAll("video"))primeVideo(v);};
primeAllVideos();
document.addEventListener("load",measureChange,true);
document.addEventListener("loadedmetadata",measureChange,true);
if(typeof ResizeObserver==="function"&&root)new ResizeObserver(measureChange).observe(root);
if(typeof MutationObserver==="function"&&root)new MutationObserver(()=>{primeAllVideos();measureChange();}).observe(root,{childList:true,subtree:true,attributes:true});
for(const e of["pointerdown","click","input","change"])document.addEventListener(e,markInteraction,true);
document.addEventListener("keydown",(e)=>{if(e.key!=="Escape")markInteraction();},true);
window.addEventListener("keydown",(e)=>{if(e.key==="Escape"&&!e.defaultPrevented)window.parent.postMessage({type:"pair-reply-escape",frameId},"*");});
document.addEventListener("toggle",()=>{markInteraction();reportHeight(false,"reader");},true);
document.addEventListener("click",(ev)=>{
  if(ev.defaultPrevented||ev.button!==0||ev.metaKey||ev.ctrlKey||ev.shiftKey||ev.altKey)return;
  const img=ev.target&&ev.target.tagName==="IMG"?ev.target:null;
  if(!img||!img.complete||img.closest('a,button,[role="button"],[data-no-zoom]'))return;
  const r=img.getBoundingClientRect();
  if(Math.max(img.naturalWidth||0,r.width)<180||r.width<100)return;
  const src=img.currentSrc||img.src||"";if(!src)return;
  const fig=img.closest("figure");const cap=fig?fig.querySelector("figcaption"):null;
  const caption=(cap&&cap.textContent?cap.textContent.trim():"")||(img.getAttribute("title")||"").trim()||undefined;
  window.parent.postMessage({type:"pair-reply-zoom",frameId,src,alt:(img.alt||"").trim()||undefined,caption},"*");
});
window.addEventListener("load",()=>{revealInitial();measureChange();});
requestAnimationFrame(revealInitial);
})();</script>`;
}

export function normalizeReplyTheme(raw: string | null): ReplyTheme {
  return raw === "dark" ? "dark" : "light";
}

export function buildHtmlReplyShellHtml(options: {
  html: string;
  theme: ReplyTheme;
  frameId: string;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
  tailwindCss?: string;
}): string {
  const trimmed = options.html.trim();
  const resizeScript = buildResizeAndThemeScript(options.frameId, true);
  const tokenStyle = formatReplyTokensTag(options.userKitCss);
  const tailwindStyle = formatReplyTailwindTag(options.tailwindCss);
  if (/^<!doctype\s|^<html[\s>]/i.test(trimmed)) {
    const withTheme = trimmed.replace(/<html(\s[^>]*)?>/i, (tag) =>
      tag.includes("data-theme=")
        ? tag
        : tag.replace(/>$/, ` data-theme="${options.theme}">`),
    );
    const headOpen = /<head(\s[^>]*)?>/i;
    const headInject = tailwindStyle
      ? `${tokenStyle}\n${tailwindStyle}`
      : tokenStyle;
    const withTokens = headOpen.test(withTheme)
      ? withTheme.replace(headOpen, (m) => `${m}\n${headInject}`)
      : `${headInject}\n${withTheme}`;
    const bodyClose = /<\/body\s*>/i;
    return bodyClose.test(withTokens)
      ? withTokens.replace(bodyClose, `${resizeScript}\n</body>`)
      : `${withTokens}\n${resizeScript}`;
  }
  return composeHtmlDocument({
    htmlAttrs: `data-theme="${options.theme}"`,
    head: [
      `<base target="_blank" />`,
      `<link rel="stylesheet" href="${vendorAssetUrl("kit.css", options.getAssetHash)}" />`,
      tokenStyle,
      `<style>${REPLY_BASE_STYLE}</style>`,
      ...(tailwindStyle ? [tailwindStyle] : []),
    ],
    body: [`<div id="__pair_reply_root__">${options.html}</div>`, resizeScript],
  });
}

export function buildTsxReplyShellHtml(options: {
  moduleUrl: string;
  vendorEntries: ReadonlyArray<readonly [string, string]>;
  theme: ReplyTheme;
  frameId: string;
  getAssetHash?: (relPath: string) => string | undefined;
  userKitCss?: string;
  tailwindCss?: string;
}): string {
  const importMapJson = escapeJsonForScript(
    buildVendorImportMap(options.vendorEntries, options.getAssetHash),
  );
  const safeMountUrl = escapeJsonForScript(
    vendorAssetUrl("mount.js", options.getAssetHash),
  );
  const tailwindStyle = formatReplyTailwindTag(options.tailwindCss);
  return composeHtmlDocument({
    htmlAttrs: `data-theme="${options.theme}"`,
    head: [
      `<base target="_blank" />`,
      `<link rel="stylesheet" href="${vendorAssetUrl("kit.css", options.getAssetHash)}" />`,
      formatReplyTokensTag(options.userKitCss),
      `<style>${REPLY_BASE_STYLE}</style>`,
      ...(tailwindStyle ? [tailwindStyle] : []),
      `<script type="importmap">${importMapJson}</script>`,
    ],
    body: [
      `<div id="__pair_reply_root__"></div>`,
      `<script type="module">
    import { mountTsxModule } from ${safeMountUrl};
    await mountTsxModule({
      rootEl: document.getElementById("__pair_reply_root__"),
      moduleUrl: ${escapeJsonForScript(options.moduleUrl)},
      exportNames: ["default", "Reply", "Artifact", "App"],
      title: null,
      retry: false,
    });
  </script>`,
      buildResizeAndThemeScript(options.frameId),
    ],
  });
}
