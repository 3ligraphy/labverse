/** Parts of Monaco that ship without types. */

/** The table of icon names and their letters in the icon font. */
declare module 'monaco-editor/base/common/codicons.js';
declare module 'monaco-editor/base/common/codiconsUtil.js' {
  export function getCodiconFontCharacters(): Record<string, number>;
}

/** The TypeScript worker. `clearFiles` makes the compiler's answers ready to be sent. */
declare module 'monaco-editor/language/typescript/ts.worker.js' {
  type Answer = { messageText: unknown; relatedInformation?: Answer[] };
  export const TypeScriptWorker: { clearFiles(answers: Answer[]): Answer[] };
}
