/**
 * Monaco's TypeScript worker with one repair. The compiler leaves a function inside some of its messages ("there are
 * types for this package, but they could not be resolved"), and a worker cannot send functions: the whole answer was
 * lost, and the file that imports such a package showed no error marks.
 */
import { TypeScriptWorker } from 'monaco-editor/language/typescript/ts.worker.js';
import { sendable } from './core/sendable';

const { clearFiles } = TypeScriptWorker;
TypeScriptWorker.clearFiles = (answers) => sendable(clearFiles(answers));
