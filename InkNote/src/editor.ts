import {
  EditorView,
  Decoration,
  keymap,
  drawSelection,
  dropCursor,
  lineNumbers,
  highlightActiveLine,
  type DecorationSet,
} from "@codemirror/view";
import {
  EditorState,
  Compartment,
  StateEffect,
  StateField,
  type Extension,
  type Range,
} from "@codemirror/state";
import {
  HighlightStyle,
  syntaxHighlighting,
  syntaxTree,
} from "@codemirror/language";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { acceptCompletion, closeCompletion, moveCompletionSelection } from "@codemirror/autocomplete";
import { CODE_FENCE, codeFenceExtensions, draftFences, previewSyntaxTree, setDraftFences } from "./editor/codeFence";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { tags as t } from "@lezer/highlight";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import { CodeBlockWidget, HrWidget } from "./editor/widgets/codeBlock";
import { BlockMathWidget, InlineMathWidget, scanMath } from "./editor/widgets/math";
import {
  TableWidget,
  insertTableAtCursor,
  parseTable,
  tableBackspace,
  tableDeleteKey,
  tableSelectionSnap,
  type TableRange,
} from "./editor/widgets/table";
import { ImageWidget, parseImage } from "./editor/widgets/image";
import { MermaidWidget } from "./editor/widgets/mermaid";
import { FrontMatterWidget } from "./editor/widgets/frontmatter";
import {
  EditableMetadataWidget,
  HtmlBlockWidget,
  InlinePreviewWidget,
} from "./editor/widgets/preview";
import { tableTab, tableShiftTab } from "./editor/commands/table";
import { enterAdjacentBlock, focusBlockStartingAt } from "./editor/widgets/editableSource";
import { bracketExtensions } from "./editor/commands/brackets";
import { editorActionKeymap, runEditorAction, type EditorAction } from "./editor/commands/format";
import { parseFrontMatter } from "./lib/frontmatter";
import { resolveAssetPath } from "./lib/paths";
import { addPendingImage } from "./lib/pendingImages";
import { IMAGE_ASSET_DIR } from "./lib/imageAssets";
import { htmlToMarkdown } from "./lib/htmlPaste";
import { HTML_TAG_PATTERN, htmlTemplate, InlineHtmlWidget } from "./editor/htmlPreview";
import { openPreviewLink } from "./editor/previewLinks";
import { safeHtmlUrl } from "./lib/htmlPolicy";
import { editorShowMessage } from "./lib/editorBridge";
import { getLocale, t as tr } from "./lib/i18n";
import { currentBlockRange } from "./editor/widgets/blockRange";

export type EditorMode = "preview" | "source";

/** 同一个 CodeMirror 文档版本只物化一次字符串，供预览构建和 onChange 复用。 */
const docTextCache = new WeakMap<object, string>();

function documentText(doc: EditorState["doc"]): string {
  const cached = docTextCache.get(doc);
  if (cached !== undefined) return cached;
  const text = doc.toString();
  docTextCache.set(doc, text);
  return text;
}

const markdownHighlight = HighlightStyle.define([
  { tag: t.heading1, class: "cm-md-h1" },
  { tag: t.heading2, class: "cm-md-h2" },
  { tag: t.heading3, class: "cm-md-h3" },
  { tag: t.heading4, class: "cm-md-h4" },
  { tag: t.heading5, class: "cm-md-h5" },
  { tag: t.heading6, class: "cm-md-h6" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: t.link, class: "cm-md-link" },
  { tag: t.url, class: "cm-md-link" },
  { tag: t.monospace, class: "cm-md-code" },
  { tag: t.processingInstruction, color: "var(--fg-faint)" },
  { tag: t.comment, color: "var(--syntax-comment)" },
  { tag: t.keyword, color: "var(--syntax-keyword)" },
  { tag: t.string, color: "var(--syntax-string)" },
  { tag: t.number, color: "var(--syntax-number)" },
  { tag: t.typeName, color: "var(--syntax-type)" },
  { tag: t.meta, color: "var(--syntax-meta)" },
  { tag: t.operator, color: "var(--syntax-operator)" },
  { tag: t.bool, color: "var(--syntax-keyword)" },
]);

const HEADINGS = new Set([
  "ATXHeading1", "ATXHeading2", "ATXHeading3",
  "ATXHeading4", "ATXHeading5", "ATXHeading6",
  "SetextHeading1", "SetextHeading2",
]);

/** 标题级别：用于给标题行加上与 Typora 一致的上方留白 */
function headingLevel(name: string): number {
  const m = /(\d)$/.exec(name);
  return m ? Number(m[1]) : 1;
}

/** 真正把标记从排版里拿掉（透明字符仍会占位，会在链接后留下大片空白） */
const HIDE_MARK = Decoration.replace({});

/**
 * 块级 Widget 都有自己的原位编辑器，CodeMirror 光标即使恢复到其源码范围内，
 * 也不能撤掉组件并露出整块 Markdown（表格会因此退回一排 `|` 源码）。
 */
function blockReveal(_from: number, _to: number) {
  return { revealFrom: 1, revealTo: 0 };
}

/**
 * 永不显形。
 *
 * 过滤条件是 `head < revealFrom || head > revealTo`，给一个空区间
 * （from > to）就永远成立。用于列表符号、引用标记这类
 * 「Typora 里根本看不到源码」的标记。
 */
const NEVER_REVEAL = { from: 1, to: 0 };

/** 任务项：兼容标准无序/有序形式，也兼容单独 `[x] 文本` 的简写。 */
const TASK_LINE_RE = /^(\s*(?:(?:[-*+]|\d+[.)])\s+)?)\[([ xX])\](\s|$)/;

const INLINE_HTML_STYLES = new Map([
  ["u", "md-underline"], ["ins", "md-underline"],
  ["sup", "md-sup"], ["sub", "md-sub"], ["mark", "md-highlight"],
  ["b", "md-strong"], ["strong", "md-strong"], ["i", "md-em"], ["em", "md-em"],
  ["s", "md-del"], ["del", "md-del"], ["kbd", "md-kbd"],
  ["code", "cm-md-code"], ["span", "md-html-span"], ["a", "cm-md-link"],
]);

function fencedCodeInfo(node: SyntaxNodeRef, doc: EditorState["doc"]): string {
  const info = node.node.getChild("CodeInfo");
  if (!info) return "";
  return doc.sliceString(info.from, info.to);
}

function fencedCodeText(node: SyntaxNodeRef, doc: EditorState["doc"]): string {
  const text = node.node.getChild("CodeText");
  if (!text) return "";
  return doc.sliceString(text.from, text.to);
}

function isInCode(tree: ReturnType<typeof syntaxTree>, from: number, to: number): boolean {
  let inside = false;
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name === "FencedCode" || node.name === "InlineCode") {
        inside = true;
        return false;
      }
    },
  });
  return inside;
}

interface LinkDefinition {
  url: string;
  title: string;
}

function normalizeLinkLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

function linkTitleText(raw: string): string {
  if (raw.length >= 2 && /["'(]/.test(raw[0])) return raw.slice(1, -1);
  return raw;
}

function collectLinkDefinitions(
  tree: ReturnType<typeof syntaxTree>,
  doc: EditorState["doc"],
): Map<string, LinkDefinition> {
  const definitions = new Map<string, LinkDefinition>();
  tree.iterate({
    enter(node) {
      if (node.name !== "LinkReference") return;
      const label = node.node.getChild("LinkLabel");
      const url = node.node.getChild("URL");
      if (!label || !url) return false;
      const rawLabel = doc.sliceString(label.from + 1, label.to - 1);
      if (rawLabel.startsWith("^")) return false;
      const title = node.node.getChild("LinkTitle");
      definitions.set(normalizeLinkLabel(rawLabel), {
        url: doc.sliceString(url.from, url.to).replace(/^<|>$/g, ""),
        title: title ? linkTitleText(doc.sliceString(title.from, title.to)) : "",
      });
      return false;
    },
  });
  return definitions;
}

function decodeEntity(raw: string): string {
  const textarea = document.createElement("textarea");
  textarea.innerHTML = raw;
  return textarea.value;
}

interface PreviewSets {
  /** 行装饰：引用/列表/任务，不随光标隐藏 */
  lines: DecorationSet;
  /** 标记隐藏与块级 Widget，未按光标过滤 */
  statics: DecorationSet;
  /** statics 按当前选区过滤后的结果 */
  visible: DecorationSet;
  /** 自带编辑能力的块（表格/代码块/公式/图表/图片/分割线/front matter）：
   *  光标以整块为单位跳过，不会掉进源码里 */
  atomicBlocks: TableRange[];
}

/**
 * 构建与光标无关的装饰。
 *
 * 只在文档变化时调用；移动光标只做一次范围受限的过滤（见 applySelection），
 * 避免每次按方向键都重新遍历语法树并把全文物化成字符串。
 */
function buildPreviewSets(
  state: EditorState,
  filePath: string | null,
): { lines: DecorationSet; statics: DecorationSet; atomicBlocks: TableRange[] } {
  const lineDecos: Range<Decoration>[] = [];
  const decos: Range<Decoration>[] = [];
  const atomicBlocks: TableRange[] = [];
  const doc = state.doc;
  // 长文档初始化时 Lezer 可能只同步解析前半段。若直接拿这棵临时树构建
  // 装饰，靠后的表格、围栏代码和 Mermaid 就会永久停留为源码。
  const tree = previewSyntaxTree(state);
  const text = documentText(doc);
  const linkDefinitions = collectLinkDefinitions(tree, doc);
  const inlineHtmlStarts = new Map<string, Array<{ from: number; to: number; raw: string }>>();
  let inlineHtmlLine = 0;

  const fm = parseFrontMatter(text);
  const fmEnd = fm ? fm.to : 0;

  const hide = (from: number, to: number, reveal?: { from: number; to: number }) => {
    if (to <= from) return;
    decos.push(
      (reveal
        ? Decoration.replace({ revealFrom: reveal.from, revealTo: reveal.to })
        : HIDE_MARK
      ).range(from, to),
    );
  };

  // 标记的「露出触发范围」是整个节点：光标落在 **粗体** 中间也应看到源码，
  // 而不是只有正好压在 ** 上时才显形
  const hideChildren = (node: SyntaxNodeRef, name: string) => {
    const reveal = { from: node.from, to: node.to };
    for (const c of node.node.getChildren(name)) hide(c.from, c.to, reveal);
  };

  /** 块级替换装饰要求区间恰好占满整行，否则会把所在行从中间劈开 */
  const coversWholeLines = (from: number, to: number) =>
    doc.lineAt(from).from === from && doc.lineAt(to).to === to;

  // CommonMark ends a raw HTML block at an empty line. Keep complete details
  // elements together so their body remains inside the interactive widget.
  const detailsEnds = new Map<number, number>();
  const detailsStack: Array<number | null> = [];
  if (/<details(?=[\s>])/i.test(text)) tree.iterate({
    enter(node) {
      if (node.name !== "HTMLBlock" || node.from < fmEnd) return;
      const raw = doc.sliceString(node.from, node.to);
      if (/^\s*<(?:!--|(?:script|style|pre|textarea)(?=[\s>]))/i.test(raw)) return;
      for (const token of raw.matchAll(HTML_TAG_PATTERN)) {
        if (token[2].toLowerCase() !== "details") continue;
        if (!token[1]) {
          detailsStack.push(token.index === 0 && coversWholeLines(node.from, node.to) ? node.from : null);
        } else {
          const start = detailsStack.pop();
          const end = node.from + token.index + token[0].length;
          if (start != null && coversWholeLines(start, end)) detailsEnds.set(start, end);
        }
      }
    },
  });
  const htmlRanges: TableRange[] = [];
  let htmlBlockEnd = -1;

  const addLineClass = (
    lineFrom: number,
    cls: string,
    attributes?: Record<string, string>,
  ) => {
    lineDecos.push(Decoration.line({ class: cls, attributes }).range(lineFrom));
  };

  /** 整块的每一行都加类（引用竖线、列表缩进） */
  const lineDecoAll = (
    from: number,
    to: number,
    cls: string,
    attributes?: Record<string, string>,
  ) => {
    const s = doc.lineAt(from).number;
    const e = doc.lineAt(to).number;
    for (let i = s; i <= e; i++) addLineClass(doc.line(i).from, cls, attributes);
  };

  const listDepth = (node: SyntaxNodeRef): number => {
    let depth = 0;
    for (let p = node.node.parent; p; p = p.parent) {
      if (p.name === "BulletList" || p.name === "OrderedList") depth++;
    }
    return depth;
  };

  tree.iterate({
    enter(node) {
      const n = node.name;
      const from = node.from;
      const to = node.to;

      // front matter 区间由专门的 Widget 接管，跳过 Lezer 在这里的误判
      // （`---` 会被解析成 HorizontalRule + SetextHeading）
      // 注意用 to <= fmEnd 判断：根节点 from 也是 0，用 from 会直接中止整棵树的遍历
      if (fm && to <= fmEnd) return false;
      if (n !== "Document" && from < htmlBlockEnd && to <= htmlBlockEnd) return false;

      if (HEADINGS.has(n)) {
        // 标题上方留白：Typora 里标题与前文之间有明显间距
        addLineClass(doc.lineAt(from).from, `md-heading md-heading-${headingLevel(n)}`);
        for (const c of node.node.getChildren("HeaderMark")) {
          decos.push(
            Decoration.mark({ class: "cm-md-heading-mark", ...blockReveal(c.from, c.to) })
              .range(c.from, c.to),
          );
          // ATX：`## ` 在行首；Setext：`===` 单独占下一行，连同换行一起吃掉
          if (c.from > from) {
            hide(c.from - 1, c.to, { from, to });
          } else {
            let end = c.to;
            if (end < to && doc.sliceString(end, end + 1) === " ") end++;
            hide(c.from, end, { from, to });
          }
        }
        return;
      }

      if (n === "QuoteMark") {
        // 必须在遍历里单独处理：只有第一行的 `>` 是 Blockquote 的直接子节点，
        // 后续行的 QuoteMark 嵌在 Paragraph / List 里，getChildren 拿不到
        let end = to;
        if (doc.sliceString(end, end + 1) === " ") end++;
        hide(from, end, NEVER_REVEAL);
        return;
      }

      if (n === "Blockquote") {
        lineDecoAll(from, to, "md-blockquote");
        return;
      }

      if (n === "StrongEmphasis" || n === "Emphasis") {
        hideChildren(node, "EmphasisMark");
        return;
      }

      if (n === "Strikethrough") {
        hideChildren(node, "StrikethroughMark");
        return;
      }

      if (n === "InlineCode") {
        hideChildren(node, "CodeMark");
        return;
      }

      if (n === "Subscript" || n === "Superscript") {
        const markName = n === "Subscript" ? "SubscriptMark" : "SuperscriptMark";
        const marks = node.node.getChildren(markName);
        if (marks.length >= 2) {
          const reveal = { from, to };
          hide(marks[0].from, marks[0].to, reveal);
          decos.push(
            Decoration.mark({ class: n === "Subscript" ? "md-sub" : "md-sup" })
              .range(marks[0].to, marks[marks.length - 1].from),
          );
          hide(marks[marks.length - 1].from, marks[marks.length - 1].to, reveal);
        }
        return;
      }

      if (n === "Entity") {
        decos.push(
          Decoration.replace({
            widget: new InlinePreviewWidget(from, to, decodeEntity(doc.sliceString(from, to)), "md-entity"),
            revealFrom: from,
            revealTo: to,
          }).range(from, to),
        );
        return;
      }

      if (n === "HardBreak") {
        hide(from, Math.max(from, to - 1), { from, to });
        return;
      }

      if (n === "ListMark" || n === "TaskMarker") {
        // 与 Typora 一致：列表符号与复选框的源码永不显形，由 CSS 画出来
        let end = to;
        if (doc.sliceString(end, end + 1) === " ") end++;
        hide(from, end, NEVER_REVEAL);
        return;
      }

      if (n === "Task") {
        const m = TASK_LINE_RE.exec(doc.lineAt(from).text);
        const done = m ? m[2].toLowerCase() === "x" : false;
        // 只给首行：复选框是 ::before 画的，多行任务项会画出好几个
        addLineClass(doc.lineAt(from).from, done ? "md-task-item md-task-done" : "md-task-item");
        return;
      }

      if (n === "ListItem") {
        const depth = listDepth(node);
        const parent = node.node.parent;
        const indentExtra = depth > 1 ? (depth - 1) * 24 : 0;
        const indentStyle =
          indentExtra > 0
            ? `--md-list-marker-left: calc(var(--editor-padding-x) + ${indentExtra}px); padding-left: calc(var(--editor-padding-x) + var(--md-list-marker-width, var(--editor-list-marker-offset)) + ${indentExtra}px);`
            : "";

        const firstLine = doc.lineAt(from);
        const lastLine = doc.lineAt(to);
        const ordered = parent?.name === "OrderedList";

        // 有序列表显示源码里真实的序号（`3.` 就该显示 3，而不是 CSS 计数器从 1 重排）
        let markerStyle = "";
        if (ordered) {
          const mark = node.node.getChild("ListMark");
          const raw = mark ? doc.sliceString(mark.from, mark.to) : "";
          const safe = raw.replace(/[^0-9.)]/g, "");
          if (safe) {
            // 1.、10.、100. 不能共用固定宽度，否则两位数起会挤出正文左缘。
            const markerWidth = Math.max(1.35, safe.length * 0.58 + 0.3).toFixed(2);
            markerStyle = `--md-marker: "${safe}"; --md-list-marker-width: ${markerWidth}em;`;
          }
        }

        // 每行只挂一条带 style 的行装饰，避免多条装饰的 style 互相覆盖
        const firstClasses = ordered
          ? "md-list-item md-ordered-list"
          : parent?.name === "BulletList"
            ? "md-list-item md-bullet-list"
            : "md-list-item";
        addLineClass(
          firstLine.from,
          firstClasses,
          indentStyle || markerStyle ? { style: `${indentStyle}${markerStyle}` } : undefined,
        );
        const continuationStyle = `${indentStyle}${ordered ? markerStyle : ""}`;
        for (let i = firstLine.number + 1; i <= lastLine.number; i++) {
          addLineClass(
            doc.line(i).from,
            "md-list-item",
            continuationStyle ? { style: continuationStyle } : undefined,
          );
        }
        return;
      }

      if (n === "Escape") {
        // `\*` 只显示 `*`，反斜杠藏掉
        hide(from, from + 1, { from, to });
        return;
      }

      if (n === "Link") {
        if (doc.sliceString(from, Math.min(to, from + 2)) === "[^") return false;
        hideChildren(node, "LinkMark");
        hideChildren(node, "URL");
        hideChildren(node, "LinkTitle");
        // 引用式链接 [文字][ref] 的 [ref] 也要藏
        hideChildren(node, "LinkLabel");
        decos.push(Decoration.mark({ class: "cm-md-link" }).range(from, to));
        return;
      }

      if (n === "Image") {
        const { alt, url, title } = parseImage(node, doc, linkDefinitions);
        const resolved = resolveAssetPath(filePath, url);
        // 行内图片必须用行内装饰，否则会把整行从中间截断
        const block = coversWholeLines(from, to);
        if (block) atomicBlocks.push({ from, to });
        decos.push(
          Decoration.replace({
            widget: new ImageWidget(from, to, url, alt, resolved, !block, title),
            block,
            ...(block ? blockReveal(from, to) : null),
          }).range(from, to),
        );
        return;
      }

      if (n === "Autolink") {
        // <https://x> 的尖括号要藏掉
        hideChildren(node, "LinkMark");
        decos.push(Decoration.mark({ class: "cm-md-link" }).range(from, to));
        return;
      }

      if (n === "URL" && node.node.parent?.name === "Paragraph") {
        decos.push(Decoration.mark({ class: "cm-md-link" }).range(from, to));
        return;
      }

      if (n === "HTMLTag") {
        const raw = doc.sliceString(from, to);
        const tag = /^<(\/?)([a-z]+)(?=[\s/>])/i.exec(raw);
        if (!tag) return;
        const closing = Boolean(tag[1]);
        const name = tag[2].toLowerCase();
        if (!closing && (name === "br" || name === "img")) {
          decos.push(Decoration.replace({
            widget: new InlineHtmlWidget(raw, name, filePath),
            revealFrom: from, revealTo: to,
          }).range(from, to));
          return;
        }
        const style = INLINE_HTML_STYLES.get(name);
        if (!style) return;
        const line = doc.lineAt(from).number;
        if (line !== inlineHtmlLine) {
          inlineHtmlLine = line;
          inlineHtmlStarts.clear();
        }
        const starts = inlineHtmlStarts.get(name) ?? [];
        if (!closing) {
          if (raw.endsWith("/>") || doc.lineAt(to).number !== line) return;
          starts.push({ from, to, raw });
          inlineHtmlStarts.set(name, starts);
          return;
        }
        const start = starts.pop();
        if (!start) return;
        const reveal = { from: start.from, to };
        hide(start.from, start.to, reveal);
        hide(from, to, reveal);
        if (start.to < from) {
          const href = name === "a"
            ? safeHtmlUrl(htmlTemplate(start.raw).firstElementChild?.getAttribute("href") ?? "", "link")
            : null;
          if (name !== "a" || href) {
            decos.push(Decoration.mark({
              class: style,
              ...(href ? { attributes: { "data-html-href": href } } : {}),
            }).range(start.to, from));
          }
        }
        return;
      }

      if (n === "LinkReference") {
        const labelNode = node.node.getChild("LinkLabel");
        const rawLabel = labelNode ? doc.sliceString(labelNode.from + 1, labelNode.to - 1) : "";
        if (rawLabel.startsWith("^")) return false;
        if (!coversWholeLines(from, to)) return false;
        const definition = linkDefinitions.get(normalizeLinkLabel(rawLabel));
        atomicBlocks.push({ from, to });
        decos.push(
          Decoration.replace({
            widget: new EditableMetadataWidget(
              from,
              to,
              doc.sliceString(from, to),
              tr(getLocale(), "editor.linkDefinition", {
                label: rawLabel,
                url: definition?.url ?? "",
              }),
              "reference",
            ),
            block: true,
            ...blockReveal(from, to),
          }).range(from, to),
        );
        return false;
      }

      if (n === "HTMLBlock") {
        const end = Math.max(to, detailsEnds.get(from) ?? to);
        if (!coversWholeLines(from, end)) return false;
        htmlBlockEnd = end;
        htmlRanges.push({ from, to: end });
        atomicBlocks.push({ from, to: end });
        decos.push(
          Decoration.replace({
            widget: new HtmlBlockWidget(from, end, doc.sliceString(from, end), filePath),
            block: true,
            ...blockReveal(from, end),
          }).range(from, end),
        );
        return false;
      }

      if (n === "CodeBlock") {
        const blockFrom = doc.lineAt(from).from;
        const blockTo = doc.lineAt(to).to;
        if (!coversWholeLines(blockFrom, blockTo)) return false;
        const code = node.node.getChildren("CodeText")
          .map((child) => doc.sliceString(child.from, child.to))
          .join("");
        atomicBlocks.push({ from: blockFrom, to: blockTo });
        decos.push(
          Decoration.replace({
            widget: new CodeBlockWidget(blockFrom, blockTo, code, "", true),
            block: true,
            ...blockReveal(blockFrom, blockTo),
          }).range(blockFrom, blockTo),
        );
        return false;
      }

      if (n === "HorizontalRule") {
        if (!coversWholeLines(from, to)) return;
        atomicBlocks.push({ from, to });
        decos.push(
          Decoration.replace({
            widget: new HrWidget(from, to),
            block: true,
            ...blockReveal(from, to),
          }).range(from, to),
        );
        return;
      }

      if (n === "Table") {
        if (!coversWholeLines(from, to)) return;
        const { header, rows, aligns } = parseTable(node, doc);
        atomicBlocks.push({ from, to });
        decos.push(
          Decoration.replace({
            widget: new TableWidget(from, to, header, rows, aligns, filePath),
            block: true,
            ...blockReveal(from, to),
          }).range(from, to),
        );
        return;
      }

      if (n === "FencedCode") {
        // 未闭合的围栏按 CommonMark 会一直吃到文末，渲染成组件会把整篇文档吞掉
        if (node.node.getChildren("CodeMark").length < 2) return;
        const lang = fencedCodeInfo(node, doc).trim().toLowerCase();
        const block = coversWholeLines(from, to);
        if (!block) {
          // 缩进在列表里的围栏代码块：只隐藏围栏，不做块级替换
          hideChildren(node, "CodeMark");
          return;
        }
        const bodyStart = doc.lineAt(from).to + 1;
        const bodyEnd = Math.max(bodyStart, doc.lineAt(to).from - 1);
        atomicBlocks.push({ from, to });
        decos.push(
          Decoration.replace({
            widget:
              lang === "mermaid"
                ? new MermaidWidget(from, to, fencedCodeText(node, doc))
                : new CodeBlockWidget(from, to, doc.sliceString(bodyStart, bodyEnd), lang),
            block: true,
            ...blockReveal(from, to),
          }).range(from, to),
        );
        return;
      }
    },
  });

  const inCode = (from: number, to: number) => htmlRanges.some((range) => from < range.to && to > range.from)
    || isInCode(tree, from, to);

  // `[x] 文本` 不是标准 GFM ListItem，Lezer 不会生成 Task 节点；作为编辑器
  // 兼容语法单独补装饰，保留源文件原样并复用同一套点击切换逻辑。
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    const match = TASK_LINE_RE.exec(line.text);
    if (!match || match[1].trim() || inCode(line.from, line.to)) continue;
    const markFrom = line.from + match[1].length;
    const markTo = markFrom + 3 + (match[3] ? 1 : 0);
    hide(markFrom, markTo, NEVER_REVEAL);
    addLineClass(
      line.from,
      match[2].toLowerCase() === "x" ? "md-task-item md-task-done" : "md-task-item",
    );
  }

  // 数学公式（$...$ / $$...$$）
  for (const math of scanMath(doc, inCode, text)) {
    if (fm && math.from < fmEnd) continue;
    if (math.block) atomicBlocks.push({ from: math.from, to: math.to });
    decos.push(
      Decoration.replace({
        widget: math.block
          ? new BlockMathWidget(math.from, math.to, math.tex)
          : new InlineMathWidget(math.from, math.to, math.tex),
        block: math.block,
        ...(math.block ? blockReveal(math.from, math.to) : null),
      }).range(math.from, math.to),
    );
  }

  const highlights = /==([^=\n]+?)==/g;
  for (const match of text.matchAll(highlights)) {
    const from = match.index;
    const to = from + match[0].length;
    if (from < fmEnd || inCode(from, to)) continue;
    const reveal = { from, to };
    hide(from, from + 2, reveal);
    decos.push(Decoration.mark({ class: "md-highlight" }).range(from + 2, to - 2));
    hide(to - 2, to, reveal);
  }


  // YAML Front Matter（fm.to 含结尾换行，块级装饰必须去掉它才是整行区间）
  if (fm) {
    const fmTo = fm.to > 0 && text[fm.to - 1] === "\n" ? fm.to - 1 : fm.to;
    if (coversWholeLines(fm.from, fmTo)) {
      atomicBlocks.push({ from: fm.from, to: fmTo });
      decos.push(
        Decoration.replace({
          widget: new FrontMatterWidget(fm.from, fmTo, fm.raw),
          block: true,
          ...blockReveal(fm.from, fmTo),
        }).range(fm.from, fmTo),
      );
    }
  }

  // 脚注引用 → 编号上标；定义 → 可点击编辑的摘要块
  const fnRe = /\[\^([^\]\n]+)\]/g;
  const footnoteNumbers = new Map<string, number>();
  const footnoteMatches: RegExpExecArray[] = [];
  let fnm: RegExpExecArray | null;
  while ((fnm = fnRe.exec(text))) {
    footnoteMatches.push(fnm);
    const label = normalizeLinkLabel(fnm[1]);
    const line = doc.lineAt(fnm.index);
    const definition = /^\s{0,3}\[\^([^\]]+)\]:/.exec(line.text);
    if (!definition && !footnoteNumbers.has(label)) footnoteNumbers.set(label, footnoteNumbers.size + 1);
  }
  for (const match of footnoteMatches) {
    const label = normalizeLinkLabel(match[1]);
    if (!footnoteNumbers.has(label)) footnoteNumbers.set(label, footnoteNumbers.size + 1);
  }

  const handledFootnoteLines = new Set<number>();
  for (const match of footnoteMatches) {
    const label = normalizeLinkLabel(match[1]);
    const number = footnoteNumbers.get(label) ?? 1;
    const from = match.index;
    const to = from + match[0].length;
    if (fm && from < fmEnd) continue;
    if (inCode(from, to)) continue;

    const line = doc.lineAt(from);
    const definition = /^\s{0,3}\[\^([^\]]+)\]:\s*(.*)$/.exec(line.text);
    if (definition && normalizeLinkLabel(definition[1]) === label) {
      if (handledFootnoteLines.has(line.number)) continue;
      handledFootnoteLines.add(line.number);
      atomicBlocks.push({ from: line.from, to: line.to });
      decos.push(
        Decoration.replace({
          widget: new EditableMetadataWidget(
            line.from,
            line.to,
            line.text,
            tr(getLocale(), "editor.footnote", {
              number,
              text: definition[2],
            }),
            "footnote",
          ),
          block: true,
          ...blockReveal(line.from, line.to),
        }).range(line.from, line.to),
      );
      continue;
    }
    decos.push(
      Decoration.replace({
        widget: new InlinePreviewWidget(from, to, String(number), "cm-md-footnote", "sup"),
        revealFrom: from,
        revealTo: to,
      }).range(from, to),
    );
  }

  // 标记 Markdown 空行，供组件边界和相邻块样式识别。
  // 空行本身仍保留正常行高，确保连续回车时光标会真实向下移动。
  const sortedBlocks = [...atomicBlocks].sort((a, b) => a.from - b.from);
  let blockIndex = 0;
  let previousBlank = false;
  for (let number = 1; number <= doc.lines; number++) {
    const line = doc.line(number);
    while (blockIndex < sortedBlocks.length && sortedBlocks[blockIndex].to < line.from) {
      blockIndex++;
    }
    const block = sortedBlocks[blockIndex];
    const insideBlock = Boolean(block && line.from >= block.from && line.to <= block.to);
    const blank = !insideBlock && line.text.trim().length === 0;
    if (blank) {
      addLineClass(line.from, previousBlank ? "md-blank-line md-blank-line-extra" : "md-blank-line");
    }
    previousBlank = blank;
  }

  return {
    lines: Decoration.set(lineDecos, true),
    statics: Decoration.set(decos, true),
    atomicBlocks,
  };
}

/**
 * 光标所在处露出源码：把光标压住的装饰过滤掉。
 *
 * 判定用的是光标位置（selection.head）而不是整个选区：否则 Ctrl+A 全选会把
 * 整篇文档一次性翻成源码，拖选时也会一路闪烁。
 *
 * 标记类装饰带 revealFrom/revealTo（所属节点的范围），所以光标落在
 * `**粗体**` 中间也会显形，而不是必须压在 `**` 上。
 *
 * `filterFrom/filterTo` 把测试范围限制在光标所在行，其余区块整块保留，
 * 因此移动光标的开销与文档长度无关。
 */
function applySelection(statics: DecorationSet, state: EditorState): DecorationSet {
  const doc = state.doc;
  const head = state.selection.main.head;
  const line = doc.lineAt(head);
  return statics.update({
    filter: (dFrom, dTo, value) => {
      const spec = value.spec as { revealFrom?: number; revealTo?: number } | null;
      const revealFrom = spec?.revealFrom ?? dFrom;
      const revealTo = spec?.revealTo ?? dTo;
      return head < revealFrom || head > revealTo;
    },
    filterFrom: line.from,
    filterTo: line.to,
  });
}

const rebuildPreviewEffect = StateEffect.define<void>();

const searchPreviewEffect = StateEffect.define<{ from: number; to: number } | null>();
const searchPreviewRange = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(value, tr) {
    if (tr.docChanged) value = null;
    for (const effect of tr.effects) if (effect.is(searchPreviewEffect)) value = effect.value;
    return value;
  },
});
const searchPreview = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) value = Decoration.none;
    for (const effect of tr.effects) {
      if (!effect.is(searchPreviewEffect)) continue;
      const match = effect.value;
      value = match ? Decoration.set([
        Decoration.line({ class: "cm-document-search-line" }).range(tr.state.doc.lineAt(match.from).from),
        ...(match.to > match.from ? [Decoration.mark({ class: "cm-document-search-match" }).range(match.from, match.to)] : []),
      ], true) : Decoration.none;
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const jumpHighlightEffect = StateEffect.define<{ pos: number; variant: "a" | "b" } | null>();
const jumpHighlight = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    if (tr.docChanged) value = Decoration.none;
    for (const effect of tr.effects) {
      if (!effect.is(jumpHighlightEffect)) continue;
      const target = effect.value;
      value = target
        ? Decoration.set([
            Decoration.line({
              class: `cm-jump-highlight cm-jump-highlight--${target.variant}`,
            }).range(tr.state.doc.lineAt(Math.min(target.pos, tr.state.doc.length)).from),
          ])
        : Decoration.none;
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** 光标以整块为单位跳过这些区域（块内部有自己的编辑器） */
const ATOMIC_MARK = Decoration.mark({});

function atomicBlockRanges(sets: PreviewSets): DecorationSet {
  if (!sets.atomicBlocks.length) return Decoration.none;
  return Decoration.set(
    sets.atomicBlocks.map((b) => ATOMIC_MARK.range(b.from, b.to)),
    true,
  );
}

function visiblePreview(statics: DecorationSet, state: EditorState, readOnly: boolean): DecorationSet {
  if (state.field(searchPreview).size) {
    return statics;
  }
  return readOnly ? statics : applySelection(statics, state);
}

function livePreview(ctx: { filePath: string | null; readOnly: boolean }): Extension {
  return StateField.define<PreviewSets>({
    create(state) {
      const built = buildPreviewSets(state, ctx.filePath);
      return { ...built, visible: visiblePreview(built.statics, state, ctx.readOnly) };
    },
    update(value, tr) {
      if (tr.docChanged || tr.effects.some((e) => e.is(rebuildPreviewEffect) || e.is(setDraftFences))) {
        const built = buildPreviewSets(tr.state, ctx.filePath);
        return { ...built, visible: visiblePreview(built.statics, tr.state, ctx.readOnly) };
      }
      if (tr.effects.some((e) => e.is(searchPreviewEffect))) {
        return { ...value, visible: visiblePreview(value.statics, tr.state, ctx.readOnly) };
      }
      if (!tr.startState.selection.eq(tr.state.selection)) {
        return ctx.readOnly
          ? value
          : { ...value, visible: visiblePreview(value.statics, tr.state, false) };
      }
      return value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.lines),
      EditorView.decorations.from(f, (v) => v.visible),
      EditorView.atomicRanges.of((view) => {
        const v = view.state.field(f, false);
        return v ? atomicBlockRanges(v) : Decoration.none;
      }),
    ],
  });
}

const previewCompartment = new Compartment();
const typewriterCompartment = new Compartment();
const lineNumbersCompartment = new Compartment();
const wrapCompartment = new Compartment();
const tabSizeCompartment = new Compartment();
const spellCheckCompartment = new Compartment();
const readOnlyCompartment = new Compartment();

function spellCheckExt(enabled: boolean): Extension {
  return EditorView.contentAttributes.of({ spellcheck: enabled ? "true" : "false" });
}

function previewExt(mode: EditorMode, ctx: { filePath: string | null; readOnly: boolean }): Extension {
  return mode === "preview"
    ? [codeFenceExtensions(), livePreview(ctx), tableSelectionSnap()]
    : [];
}

/**
 * 打字机模式。
 *
 * 必须在更新周期之外派发：CodeMirror 在 `ViewPlugin.update()` 里调用
 * `view.dispatch()` 会抛 "Calls to EditorView.update are not allowed while an
 * update is in progress"，异常被吞掉后整个插件会被 deactivate。
 */
function typewriterExt(enabled: boolean): Extension {
  if (!enabled) return [];
  let frame = 0;
  return EditorView.updateListener.of((u) => {
    if (!u.selectionSet && !u.docChanged) return;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const view = u.view;
      if (!view.dom.isConnected) return;
      view.dispatch({
        effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }),
      });
    });
  });
}

/**
 * 插入图片。
 *
 * 先在内存暂存并立刻回显，等文档保存成功时再统一落盘。
 * 这样撤销或放弃编辑不会在附件目录留下孤儿文件。
 */
let fallbackImageId = 0;

async function insertImage(
  view: EditorView,
  bytes: Uint8Array,
  ext = "png",
  mime = "image/png",
  documentId = "",
) {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${++fallbackImageId}`;
  const name = `image-${id}.${ext}`;
  const rel = `${IMAGE_ASSET_DIR}/${name}`;
  addPendingImage(rel, bytes, mime, documentId);

  const insert = `![](${rel})`;
  const pos = view.state.selection.main.head;
  const line = view.state.doc.lineAt(pos);
  const atLineStart = pos === line.from;
  const lineEmpty = line.text.trim().length === 0;
  const block = atLineStart && lineEmpty ? `${insert}\n` : `\n${insert}\n`;
  const endPos = pos + block.length;
  view.dispatch({
    changes: { from: pos, insert: block },
    selection: { anchor: endPos },
    scrollIntoView: true,
    userEvent: "input.image",
  });
  editorShowMessage(
    tr(getLocale(), "toast.imagePending"),
  );
}

function normalizeWs(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function htmlTextContent(html: string): string {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return normalizeWs(doc.body.textContent ?? "");
  } catch {
    return "";
  }
}

function shouldHandleImagePaste(event: ClipboardEvent): boolean {
  const items = event.clipboardData?.items;
  if (!items?.length) return false;

  let hasImageFile = false;
  for (const item of items) {
    if (item.kind === "file" && item.type.startsWith("image/")) hasImageFile = true;
  }
  if (!hasImageFile) return false;

  // 只在剪贴板没有实际文字时按图片处理。
  // 不能因为存在 text/html 就放弃 —— 从浏览器、Word、聊天软件复制图片时，
  // 剪贴板里几乎总会同时塞一份 <img> 的 HTML，之前那条判断把图片粘贴全挡掉了。
  const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
  return text.length === 0;
}

/** Ctrl+Shift+V 请求「粘贴为纯文本」，由紧随其后的 paste 事件消费 */
let plainPasteRequested = false;

/**
 * ```lang 或 $$ 之后按回车：补上闭合标记并直接进入组件里编辑。
 *
 * 不做这一步的话，未闭合围栏按 CommonMark 会一路吃到文档末尾，
 * 整篇文章都会变成一个代码块。
 */
function openBlockOnEnter(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) return false;

  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.to) return false;

  const fence = CODE_FENCE.exec(line.text);
  const math = /^\$\$\s*$/.test(line.text);
  if (!fence && !math) return false;

  // 已经是完整代码块（比如光标停在被展开的源码里）就别再插一道围栏，
  // 直接进组件编辑
  const drafts = state.field(draftFences, false) ?? [];
  if (fence && !drafts.includes(line.from)) {
    let node: SyntaxNode | null = syntaxTree(state).resolveInner(line.from, 1);
    for (; node; node = node.parent) {
      if (node.name !== "FencedCode") continue;
      if (node.getChildren("CodeMark").length >= 2) {
        focusBlockStartingAt(view, node.from);
        return true;
      }
      break;
    }
  }

  const closing = fence ? fence[1] : "$$";
  const insert = `\n\n${closing}`;
  const blockFrom = line.from;
  const blockTo = line.to + insert.length;

  view.dispatch({
    changes: { from: line.to, insert },
    // 光标先停在块外，随后把焦点交给组件内部的编辑区
    selection: { anchor: blockTo },
    effects: setDraftFences.of(drafts.filter((from) => from !== blockFrom).map((from) => (
      from > line.to ? from + insert.length : from
    ))),
    userEvent: "input.block",
    scrollIntoView: true,
  });
  focusBlockStartingAt(view, blockFrom);
  return true;
}

/** 在任意块组件边界按回车时创建一个真正可输入的空段落。 */
function insertParagraphAtBlockBoundary(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;

  const blocks = view.dom.querySelectorAll<HTMLElement>(
    [
      ".md-codeblock-widget",
      ".md-table-widget",
      ".md-image-widget",
      ".md-mermaid-widget",
      ".md-frontmatter-widget",
      ".md-hr-widget",
      ".md-math-block",
      ".md-metadata-widget",
      ".md-html-widget",
    ].join(", "),
  );
  for (const block of blocks) {
    const range = currentBlockRange(view, block);
    if (!range) continue;
    if (sel.head === range.from) {
      view.dispatch({
        changes: { from: range.from, insert: "\n" },
        selection: { anchor: range.from },
        userEvent: "input",
        scrollIntoView: true,
      });
      return true;
    }
    if (sel.head === range.to) {
      view.dispatch({
        changes: { from: range.to, insert: "\n" },
        selection: { anchor: range.to + 1 },
        userEvent: "input",
        scrollIntoView: true,
      });
      return true;
    }
  }
  return false;
}

/** 标题行首回车：停在新段落里，而不是插入后仍跟着标题导致空行立即折叠。 */
function insertParagraphBeforeHeading(view: EditorView): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const line = view.state.doc.lineAt(sel.head);
  if (sel.head !== line.from || !/^\s{0,3}#{1,6}(?:\s|$)/.test(line.text)) return false;

  view.dispatch({
    changes: { from: line.from, insert: "\n" },
    selection: { anchor: line.from },
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
}

function urlAtPos(state: EditorState, pos: number): string | null {
  const tree = syntaxTree(state);
  const definitions = collectLinkDefinitions(tree, state.doc);
  const asUrl = (value: string) => {
    const url = value.replace(/^<|>$/g, "");
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(url) ? `mailto:${url}` : url;
  };

  let node: SyntaxNode | null = tree.resolveInner(pos, -1);
  for (; node; node = node.parent) {
    if (node.name === "URL" || node.name === "Autolink") {
      return asUrl(state.doc.sliceString(node.from, node.to));
    }
    if (node.name !== "Link") continue;
    if (state.doc.sliceString(node.from, Math.min(node.to, node.from + 2)) === "[^") return null;

    const direct = node.getChild("URL");
    if (direct) return asUrl(state.doc.sliceString(direct.from, direct.to));

    const marks = node.getChildren("LinkMark");
    const visibleLabel = marks.length >= 2
      ? state.doc.sliceString(marks[0].to, marks[1].from)
      : "";
    const reference = node.getChild("LinkLabel");
    const rawReference = reference
      ? state.doc.sliceString(reference.from + 1, reference.to - 1) || visibleLabel
      : visibleLabel;
    return definitions.get(normalizeLinkLabel(rawReference))?.url ?? null;
  }
  return null;
}

function mediaHandlers(assetContext: { filePath: string | null }, onOpenMarkdown?: (content: string, path?: string) => void, documentId = ""): Extension {
  return EditorView.domEventHandlers({
    paste(event, view) {
      // Ctrl/Cmd+Shift+V：粘贴为纯文本，跳过 HTML → Markdown 转换
      if (plainPasteRequested) {
        plainPasteRequested = false;
        return false;
      }
      const htmlClip = event.clipboardData?.getData("text/html")?.trim() ?? "";
      const plainClip = event.clipboardData?.getData("text/plain") ?? "";
      // 从代码编辑器复制 Markdown 时剪贴板会同时带一份「带语法着色的 HTML」，
      // 两者文字内容相同 —— 这种情况必须按纯文本粘，否则原文会被转换器改写
      const htmlIsJustStyledText =
        !!htmlClip && !!plainClip && htmlTextContent(htmlClip) === normalizeWs(plainClip);

      if (htmlClip && !htmlIsJustStyledText && !shouldHandleImagePaste(event)) {
        const md = htmlToMarkdown(htmlClip);
        if (md.trim().length > 1) {
          event.preventDefault();
          const { from, to } = view.state.selection.main;
          view.dispatch({ changes: { from, to, insert: md }, scrollIntoView: true });
          return true;
        }
      }
      if (!shouldHandleImagePaste(event)) return false;
      const items = event.clipboardData?.items;
      if (!items) return false;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          event.preventDefault();
          const file = item.getAsFile();
          if (!file) return true;
          void file.arrayBuffer().then((buf) => {
            const ext = file.type.split("/")[1] || "png";
            void insertImage(view, new Uint8Array(buf), ext, file.type || "image/png", documentId);
          });
          return true;
        }
      }
      return false;
    },
    drop(event, view) {
      const files = event.dataTransfer?.files;
      if (!files?.length) return false;

      const file = files[0];
      const isImage =
        file.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(file.name);
      const isMarkdown = /\.(md|markdown|txt)$/i.test(file.name);

      if (isMarkdown && onOpenMarkdown) {
        event.preventDefault();
        const path = (file as File & { path?: string }).path;
        void file.text().then((text) => {
          onOpenMarkdown(text, path);
        });
        return true;
      }

      if (!isImage) return false;
      event.preventDefault();
      void file.arrayBuffer().then((buf) => {
        const ext = file.name.split(".").pop() || "png";
        void insertImage(view, new Uint8Array(buf), ext, file.type || "image/png", documentId);
      });
      return true;
    },
    mousedown(event, view) {
      if (event.button !== 0) return false;

      let pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const target = event.target as HTMLElement;
      // 普通点击用于定位和编辑，Ctrl/Cmd + 点击打开链接。
      const link = target.closest<HTMLElement>("[data-html-href]") ?? target.closest<HTMLElement>(".cm-md-link");
      if (link && (event.ctrlKey || event.metaKey)) {
        const url = link.dataset.htmlHref ?? (pos == null ? null : urlAtPos(view.state, pos));
        if (url) {
          event.preventDefault();
          openPreviewLink(view, url, assetContext.filePath, pos ?? view.posAtDOM(link));
          return true;
        }
      }

      const taskLine = target.closest(".cm-line.md-task-item");
      if (!taskLine) return false;

      // 点击伪元素方框时 posAtCoords 偶尔会落到相邻行；实际命中的行 DOM 才是准绳。
      const taskLinePos = view.posAtDOM(taskLine, 0);
      const line = view.state.doc.lineAt(taskLinePos);
      const m = TASK_LINE_RE.exec(line.text);
      if (!m) return false;

      const bracketPos = line.from + m[1].length;
      const onBrackets = pos != null && pos >= bracketPos && pos <= bracketPos + 3;

      const rect = taskLine.getBoundingClientRect();
      const style = getComputedStyle(taskLine);
      const fontSize = Number.parseFloat(style.fontSize) || 16;
      const paddingLeft = Number.parseFloat(style.paddingLeft);
      const nested = taskLine.getAttribute("style")?.includes("--md-list-marker-left") ?? false;
      const markerOffsetRaw = (
        nested ? style.getPropertyValue("--md-list-marker-width") : ""
      ).trim() || style.getPropertyValue("--editor-list-marker-offset").trim();
      const markerOffsetValue = Number.parseFloat(markerOffsetRaw);
      const markerOffset = Number.isFinite(markerOffsetValue)
        ? markerOffsetValue * (markerOffsetRaw.endsWith("em") ? fontSize : 1)
        : 22;
      const checkboxLeft = Number.isFinite(paddingLeft)
        ? rect.left + paddingLeft - markerOffset
        : rect.left;
      // 视觉方框 14px，四周再留出容易点中的热区；嵌套项不能按整行左侧判断。
      const onCheckboxVisual =
        event.clientX >= checkboxLeft - 6 && event.clientX <= checkboxLeft + 20;

      if (!onBrackets && !onCheckboxVisual) return false;

      const checked = m[2].toLowerCase() === "x";
      const newMark = checked ? " " : "x";
      view.dispatch({
        changes: { from: bracketPos + 1, to: bracketPos + 2, insert: newMark },
        userEvent: "input.toggleTask",
      });
      event.preventDefault();
      return true;
    },
    keydown(event, view) {
      if (event.key === "Control" || event.key === "Meta") {
        view.dom.classList.add("cm-mod-held");
      }
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v") {
        plainPasteRequested = true;
        // 兜底：粘贴事件没来（比如被系统吞了）就自动复位
        window.setTimeout(() => { plainPasteRequested = false; }, 500);
      }
      return false;
    },
    keyup(event, view) {
      if (event.key === "Control" || event.key === "Meta") {
        view.dom.classList.remove("cm-mod-held");
      }
      return false;
    },
    blur(_event, view) {
      view.dom.classList.remove("cm-mod-held");
      return false;
    },
  });
}

export type { EditorAction };

export interface EditorHandle {
  previewSearchMatch: (match: { from: number; to: number } | null) => void;
  view: EditorView;
  setMode: (m: EditorMode) => void;
  setFilePath: (path: string | null) => void;
  refreshPreview: () => void;
  setTypewriter: (on: boolean) => void;
  setLineNumbers: (on: boolean) => void;
  setWordWrap: (on: boolean) => void;
  setTabSize: (n: number) => void;
  setSpellCheck: (on: boolean) => void;
  setReadOnly: (on: boolean) => void;
  scrollToLine: (line: number) => void;
  runAction: (action: EditorAction) => boolean;
  insertTable: (rows: number, cols: number) => boolean;
  destroy: () => void;
}

export interface EditorOptions {
  documentId?: string;
  mode: EditorMode;
  filePath: string | null;
  typewriter: boolean;
  lineNumbers: boolean;
  wordWrap: boolean;
  tabSize: number;
  spellCheck: boolean;
  readOnly?: boolean;
  onChange: (doc: string) => void;
  onModeChange: (m: EditorMode) => void;
  onCursorLine?: (line: number) => void;
  onOpenMarkdown?: (content: string, path?: string) => void;
  onViewportRange?: (from: number, to: number) => void;
}

export function createEditor(
  parent: HTMLElement,
  initialDoc: string,
  opts: EditorOptions,
): EditorHandle {
  let mode = opts.mode;
  let typewriter = opts.typewriter;
  let readOnly = Boolean(opts.readOnly);
  const assetContext = { filePath: opts.filePath, readOnly };

  function toggleMode() {
    if (readOnly) return;
    mode = mode === "preview" ? "source" : "preview";
    view.dispatch({
      effects: previewCompartment.reconfigure(previewExt(mode, assetContext)),
    });
    opts.onModeChange(mode);
  }

  const state = EditorState.create({
    doc: initialDoc,
    extensions: [
      searchPreviewRange,
      searchPreview,
      jumpHighlight,
      history(),
      drawSelection(),
      dropCursor(),
      // 默认不画高亮底色，只是给当前行打标记，供专注模式变暗使用
      highlightActiveLine(),
      lineNumbersCompartment.of(opts.lineNumbers ? lineNumbers() : []),
      wrapCompartment.of(opts.wordWrap ? EditorView.lineWrapping : []),
      tabSizeCompartment.of(EditorState.tabSize.of(opts.tabSize)),
      spellCheckCompartment.of(spellCheckExt(opts.spellCheck)),
      readOnlyCompartment.of([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
      EditorState.transactionFilter.of((transaction) => (
        readOnly && transaction.docChanged && !transaction.isUserEvent("input.toggleTask")
          ? []
          : transaction
      )),
      markdown({ base: markdownLanguage }),
      syntaxHighlighting(markdownHighlight),
      // 必须排在 defaultKeymap 之前，否则退格删整对不生效
      bracketExtensions(),
      keymap.of([
        // 与 App 的全局 Ctrl+/ 冲突：不阻断冒泡的话会被切回来
        { key: "Mod-/", run: () => { toggleMode(); return true; }, stopPropagation: true },
        ...editorActionKeymap(),
        { key: "Tab", run: acceptCompletion },
        { key: "ArrowDown", run: moveCompletionSelection(true) },
        { key: "ArrowUp", run: moveCompletionSelection(false) },
        { key: "Escape", run: closeCompletion },
        // 先确认正在输入的围栏，再处理已有组件的边界回车。
        { key: "Enter", run: (v: EditorView) => mode === "preview"
          && Boolean(v.state.field(draftFences, false)?.includes(v.state.doc.lineAt(v.state.selection.main.head).from))
          && openBlockOnEnter(v) },
        { key: "Enter", run: (v: EditorView) => mode === "preview" && insertParagraphBeforeHeading(v) },
        // 组件位于文档首尾时，边界没有相邻正文行可承接原生回车
        { key: "Enter", run: (v: EditorView) => mode === "preview" && insertParagraphAtBlockBoundary(v) },
        { key: "Enter", run: (v: EditorView) => mode === "preview" && openBlockOnEnter(v) },
        // 块级组件是原子区间，光标会整块跳过；在边界上把焦点交给组件内部编辑器
        { key: "ArrowDown", run: (v: EditorView) => enterAdjacentBlock(v, true, false) },
        { key: "ArrowUp", run: (v: EditorView) => enterAdjacentBlock(v, false, false) },
        { key: "ArrowRight", run: (v: EditorView) => enterAdjacentBlock(v, true, true) },
        { key: "ArrowLeft", run: (v: EditorView) => enterAdjacentBlock(v, false, true) },
        { key: "Tab", run: tableTab },
        { key: "Shift-Tab", run: tableShiftTab },
        { key: "Backspace", run: tableBackspace },
        { key: "Delete", run: tableDeleteKey },
        // markdownKeymap 必须排在 defaultKeymap 前面，否则回车续列表会被
        // insertNewlineAndIndent 抢先处理掉
        ...markdownKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        indentWithTab,
      ]),
      search({ top: true }),
      highlightSelectionMatches(),
      previewCompartment.of(previewExt(mode, assetContext)),
      typewriterCompartment.of(typewriterExt(typewriter)),
      mediaHandlers(assetContext, opts.onOpenMarkdown, opts.documentId),
      EditorView.updateListener.of((u) => {
        // Widget contents are rendered separately from CodeMirror text. Highlight
        // the component instead of removing its replacement and revealing source.
        if (u.viewportChanged || u.docChanged || u.selectionSet || u.transactions.some((tr) => tr.effects.length)) {
          const match = u.state.field(searchPreviewRange);
          u.view.contentDOM.querySelectorAll<HTMLElement>("[data-block-len]").forEach((element) => {
            const range = match ? currentBlockRange(u.view, element) : null;
            element.classList.toggle("cm-document-search-component", Boolean(match && range && range.from < match.to && range.to > match.from));
          });
        }
        if (u.docChanged) opts.onChange(documentText(u.state.doc));
        if (u.selectionSet) {
          const line = u.state.doc.lineAt(u.state.selection.main.head).number;
          opts.onCursorLine?.(line);
        }
        if (u.viewportChanged || u.selectionSet) {
          const from = u.state.doc.lineAt(u.view.viewport.from).number;
          const to = u.state.doc.lineAt(u.view.viewport.to).number;
          opts.onViewportRange?.(from, to);
        }
      }),
    ],
  });

  const view = new EditorView({ state, parent });
  let jumpTimer: number | null = null;
  let jumpVariant: "a" | "b" = "a";

  const clearJumpTimer = () => {
    if (jumpTimer !== null) {
      window.clearTimeout(jumpTimer);
      jumpTimer = null;
    }
  };

  return {
    view,
    setMode: (m: EditorMode) => {
      if (readOnly && m === "source") return;
      if (m !== mode) toggleMode();
    },
    setFilePath: (path: string | null) => {
      if (assetContext.filePath === path) return;
      assetContext.filePath = path;
      if (mode === "preview") {
        view.dispatch({ effects: rebuildPreviewEffect.of() });
      }
    },
    refreshPreview: () => {
      if (mode === "preview") view.dispatch({ effects: rebuildPreviewEffect.of() });
    },
    setTypewriter: (on: boolean) => {
      if (on === typewriter) return;
      typewriter = on;
      view.dispatch({
        effects: typewriterCompartment.reconfigure(typewriterExt(typewriter)),
      });
    },
    setLineNumbers: (on: boolean) => {
      view.dispatch({
        effects: lineNumbersCompartment.reconfigure(on ? lineNumbers() : []),
      });
    },
    setWordWrap: (on: boolean) => {
      view.dispatch({
        effects: wrapCompartment.reconfigure(on ? EditorView.lineWrapping : []),
      });
    },
    setTabSize: (n: number) => {
      view.dispatch({
        effects: tabSizeCompartment.reconfigure(EditorState.tabSize.of(n)),
      });
    },
    setSpellCheck: (on: boolean) => {
      view.dispatch({
        effects: spellCheckCompartment.reconfigure(spellCheckExt(on)),
      });
    },
    setReadOnly: (on: boolean) => {
      if (on === readOnly) return;
      readOnly = on;
      assetContext.readOnly = on;
      const forcePreview = on && mode === "source";
      if (forcePreview) mode = "preview";
      view.dispatch({
        effects: [
          readOnlyCompartment.reconfigure([
            EditorState.readOnly.of(on),
            EditorView.editable.of(!on),
          ]),
          ...(forcePreview
            ? [previewCompartment.reconfigure(previewExt("preview", assetContext))]
            : mode === "preview"
              ? [rebuildPreviewEffect.of()]
              : []),
        ],
      });
      if (forcePreview) opts.onModeChange("preview");
      if (on) {
        view.dom.querySelectorAll<HTMLElement>(".md-mermaid-widget.md-block--editing, .md-math-block.md-block--editing").forEach((block) => {
          block.classList.remove("md-block--editing");
          const source = block.querySelector<HTMLElement>(".md-block-source");
          if (source === document.activeElement) source?.blur();
        });
        view.requestMeasure();
      }
    },
    scrollToLine: (line: number) => {
      const n = Math.max(1, Math.min(line, view.state.doc.lines));
      const pos = view.state.doc.line(n).from;
      clearJumpTimer();
      jumpVariant = jumpVariant === "a" ? "b" : "a";
      view.dispatch({
        effects: [
          EditorView.scrollIntoView(pos, { y: "center" }),
          jumpHighlightEffect.of({ pos, variant: jumpVariant }),
        ],
        selection: { anchor: pos },
      });
      jumpTimer = window.setTimeout(() => {
        jumpTimer = null;
        if (view.dom.isConnected) {
          view.dispatch({ effects: jumpHighlightEffect.of(null) });
        }
      }, 1850);
      view.focus();
    },
    previewSearchMatch: (match) => {
      const range = match && {
        from: Math.max(0, Math.min(match.from, view.state.doc.length)),
        to: Math.max(0, Math.min(match.to, view.state.doc.length)),
      };
      view.dispatch({
        effects: [searchPreviewEffect.of(range),
          ...(range ? [EditorView.scrollIntoView(range.from, { y: "center" })] : [])],
        ...(range ? { selection: { anchor: range.from, head: range.to } } : {}),
      });
    },
    runAction: (action: EditorAction) => runEditorAction(view, action),
    insertTable: (rows: number, cols: number) => insertTableAtCursor(view, rows, cols),
    destroy: () => {
      clearJumpTimer();
      view.destroy();
    },
  };
}
