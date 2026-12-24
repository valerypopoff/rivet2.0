import { css } from '@emotion/react';
import { useAtomValue } from 'jotai';
import { type CSSProperties, type FC, useCallback, useEffect, useRef, useState } from 'react';
import { themeState } from '../state/settings.js';
import { monaco } from '../utils/monaco/codeEditorMonaco.js';
import { resolveMonacoDisplayTheme } from './codeEditorTheme.js';

const DIFF_EDITOR_LINE_HEIGHT = 20;
const DIFF_EDITOR_MIN_HEIGHT = 56;
const DIFF_EDITOR_MAX_HEIGHT = 720;

const styles = css`
  height: min(58vh, var(--project-compare-monaco-diff-height));
  min-height: ${DIFF_EDITOR_MIN_HEIGHT}px;
  overflow: hidden;
  position: relative;

  &::before {
    background: var(--settings-collapsible-border);
    bottom: 0;
    content: '';
    left: 50%;
    pointer-events: none;
    position: absolute;
    top: 0;
    width: 1px;
    z-index: 3;
  }

  .monaco-diff-editor,
  .monaco-editor,
  .monaco-editor .margin,
  .monaco-editor-background,
  .monaco-editor .inputarea.ime-input,
  .monaco-editor .overflow-guard {
    background: transparent !important;
  }

  .monaco-sash,
  .monaco-scrollable-element > .shadow,
  .monaco-editor .scroll-decoration {
    box-shadow: none !important;
    display: none !important;
  }

  .monaco-editor .decorationsOverviewRuler {
    opacity: 0.85;
  }

  .monaco-editor .diff-text-removed {
    color: color-mix(in srgb, var(--error-light) 40%, var(--foreground-bright));
  }

  .monaco-editor .diff-text-added {
    color: color-mix(in srgb, var(--success-light) 40%, var(--foreground-bright));
  }

  .monaco-scrollable-element > .scrollbar {
    opacity: 0.8;
  }

  .original-in-monaco-diff-editor .decorationsOverviewRuler,
  .original-in-monaco-diff-editor .monaco-scrollable-element > .scrollbar.vertical {
    display: none !important;
  }
`;

type ProjectComparisonDiffEditorProps = {
  currentText: string;
  previousText: string;
  wrapLines?: boolean;
};

export const ProjectComparisonDiffEditor: FC<ProjectComparisonDiffEditorProps> = ({
  currentText,
  previousText,
  wrapLines = false,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monaco.editor.IStandaloneDiffEditor>();
  const appTheme = useAtomValue(themeState);
  const resolvedTheme = resolveMonacoDisplayTheme(undefined, appTheme);
  const [editorHeight, setEditorHeight] = useState(() => getEstimatedDiffEditorHeight(previousText, currentText));
  const updateEditorHeight = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) {
      return;
    }

    const nextHeight = getMeasuredDiffEditorHeight(editor);
    setEditorHeight((height) => (height === nextHeight ? height : nextHeight));
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const editor = monaco.editor.createDiffEditor(container, {
      readOnly: true,
      originalEditable: false,
      renderSideBySide: true,
      renderSideBySideInlineBreakpoint: 0,
      enableSplitViewResizing: false,
      automaticLayout: false,
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      lineNumbers: 'on',
      lineNumbersMinChars: 2,
      lineHeight: DIFF_EDITOR_LINE_HEIGHT,
      padding: {
        bottom: 0,
        top: 0,
      },
      folding: true,
      foldingStrategy: 'auto',
      showFoldingControls: 'mouseover',
      overviewRulerBorder: false,
      wordWrap: 'off',
      ignoreTrimWhitespace: false,
      renderIndicators: true,
      scrollbar: {
        alwaysConsumeMouseWheel: false,
        horizontal: 'auto',
        horizontalScrollbarSize: 12,
      },
    });
    editorRef.current = editor;
    const resizeObserver = new ResizeObserver(() => editor.layout());
    const removed = editor.getOriginalEditor().createDecorationsCollection();
    const added = editor.getModifiedEditor().createDecorationsCollection();
    const disposables = [
      editor.onDidUpdateDiff(() => {
        const model = editor.getModel();
        if (!model) return;
        const changes = editor.getLineChanges() ?? [];
        removed.set(changedTextDecorations(changes, model, 'original'));
        added.set(changedTextDecorations(changes, model, 'modified'));
        updateEditorHeight();
      }),
      editor.getModifiedEditor().onDidContentSizeChange(updateEditorHeight),
      editor.getOriginalEditor().onDidContentSizeChange(updateEditorHeight),
    ];

    resizeObserver.observe(container);
    editor.layout();

    return () => {
      resizeObserver.disconnect();
      disposables.forEach((disposable) => disposable.dispose());
      editorRef.current = undefined;
      editor.dispose();
    };
  }, [updateEditorHeight]);

  useEffect(() => {
    monaco.editor.setTheme(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.updateOptions({ wordWrap: wrapLines ? 'on' : 'off', diffWordWrap: wrapLines ? 'on' : 'off' });
    editor.layout();
    updateEditorHeight();
  }, [wrapLines, updateEditorHeight]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // setValue clears decorations that Monaco still uses to map the previous
    // diff. Give each comparison its own model pair and keep the editor.
    const original = monaco.editor.createModel(previousText, 'plaintext');
    const modified = monaco.editor.createModel(currentText, 'plaintext');
    editor.setModel({ original, modified });
    updateEditorHeight();

    return () => {
      editorRef.current?.setModel(null);
      original.dispose();
      modified.dispose();
    };
  }, [currentText, previousText, updateEditorHeight]);

  useEffect(() => {
    const animationFrame = requestAnimationFrame(() => editorRef.current?.layout());
    return () => cancelAnimationFrame(animationFrame);
  }, [editorHeight]);

  return (
    <div
      ref={containerRef}
      css={styles}
      className="project-compare-monaco-diff-editor"
      style={{ '--project-compare-monaco-diff-height': `${editorHeight}px` } as CSSProperties}
    />
  );
};

// Monaco paints the diff backgrounds separately from the text. Reuse its
// character ranges so shared prefixes and unchanged parts keep their color.
function changedTextDecorations(
  changes: monaco.editor.ILineChange[],
  model: monaco.editor.IDiffEditorModel,
  side: 'original' | 'modified',
): monaco.editor.IModelDeltaDecoration[] {
  const options = { inlineClassName: side === 'original' ? 'diff-text-removed' : 'diff-text-added' };
  const decorations: monaco.editor.IModelDeltaDecoration[] = [];
  for (const change of changes) {
    const end = change[`${side}EndLineNumber`];
    if (!end) continue; // This side is empty for a whole-line insertion or deletion.
    if (!change.charChanges?.length) {
      const range = new monaco.Range(change[`${side}StartLineNumber`], 1, end, model[side].getLineMaxColumn(end));
      decorations.push({ range, options });
      continue;
    }
    for (const part of change.charChanges) {
      const range = new monaco.Range(
        part[`${side}StartLineNumber`],
        part[`${side}StartColumn`],
        part[`${side}EndLineNumber`],
        part[`${side}EndColumn`],
      );
      if (!range.isEmpty()) decorations.push({ range, options });
    }
  }
  return decorations;
}

function getMeasuredDiffEditorHeight(editor: monaco.editor.IStandaloneDiffEditor): number {
  return clampDiffEditorHeight(
    Math.max(editor.getOriginalEditor().getContentHeight(), editor.getModifiedEditor().getContentHeight()),
  );
}

function getEstimatedDiffEditorHeight(previousText: string, currentText: string): number {
  const lineCount = Math.max(getLineCount(previousText), getLineCount(currentText));
  return clampDiffEditorHeight(lineCount * DIFF_EDITOR_LINE_HEIGHT);
}

function clampDiffEditorHeight(height: number): number {
  return Math.min(DIFF_EDITOR_MAX_HEIGHT, Math.max(DIFF_EDITOR_MIN_HEIGHT, Math.ceil(height)));
}

function getLineCount(text: string): number {
  return Math.max(1, text.split(/\r\n|\r|\n/).length);
}

export default ProjectComparisonDiffEditor;
