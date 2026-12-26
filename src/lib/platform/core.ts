/**
 * MODULE PLATFORM — rules. Modules and their labs are authored in the node builder (/admin/builder) as
 * flows: nodes on a canvas joined by edges, read in order from the Start node. A lab flow compiles into
 * the same building blocks the file-based labs use (Part, Task, Playground exercise, Checkpoint, Terminal,
 * Repo submit, Check-in), plus an outline in MDX syntax that the progress tracker already understands,
 * so attendance, sessions, Done ticks, graded exercises and the admin dashboards work unchanged.
 * Pure functions only, so they are unit-tested (tests/platform.test.ts) and shared with the builder UI.
 */
import { ALWAYS_OPEN } from '../progress/mode.ts';
import type { Check, Step } from '../../runner/protocol';
import { DEFAULT_FACULTY } from '../accounts/core.ts';
import { parseCppChecks, type CppCheck } from '../../lab/cpp/checks.ts';
import { parseChart, type Chart } from '../../lab/flow/chart.ts';
import { checkChart, parseFlowChecks } from '../../lab/flow/check.ts';
import { runChart } from '../../lab/flow/run.ts';
import { parseAgentScript, parseDiff, parseRubric, type AgentStep, type DiffLine, type RubricItem } from '../../lab/ai/core.ts';

/* --------------------------------------------------------------- node types */

export type FieldKind = 'text' | 'textarea' | 'markdown' | 'code' | 'number' | 'select' | 'lines' | 'checks' | 'color';
export type Field = { key: string; label: string; kind: FieldKind; options?: string[]; placeholder?: string; help?: string; max?: number };
/**
 * Canvas component kits. Every module can use the core kit; the admin chooses per module which other lab
 * components its builders see in the palette (mobile: live React Native editor + terminal; web: AI prompts,
 * website previews, a live HTML/CSS sandbox and click paths for no-code website labs).
 */
export type Kit = 'core' | 'mobile' | 'web' | 'cpp' | 'ai';
export const KITS: Record<Kit, { label: string; hint: string }> = {
  core: { label: 'Core', hint: 'Parts, tasks, text, media, quizzes and check-in — every module' },
  mobile: { label: 'Mobile development', hint: 'Live React Native editor with phone emulator, terminal, repo link' },
  web: { label: 'No-code web & AI', hint: 'AI prompt cards, website previews, live HTML/CSS sandbox, click paths' },
  cpp: { label: 'C++ programming', hint: 'Live C++ editor with console and memory view, predict-then-run, order-the-lines puzzles, animated visuals' },
  ai: { label: 'AI for coding', hint: 'Prompt workbench with a live ingredient scanner, coding-agent run simulator, review-the-AI-diff, animated AI visuals' },
};

/** The animated AI-for-coding visuals a builder can place (label shown in the builder → id used by the page). */
export const AI_VISUALS: Record<string, string> = {
  'The agent loop: gather → plan → act → verify': 'loop',
  'The context window: what the agent can see': 'context',
  'Anatomy of a great coding prompt': 'anatomy',
  'Vague → specific: how many guesses?': 'specificity',
  'A PRD for the agent: sections → tasks': 'prd',
};
/** module page designs: the platform's standard look, or the futuristic neon design (AI for Coding) */
export const MODULE_SKINS: Record<string, string> = { Standard: '', 'Neon (futuristic)': 'neon' };

/** The animated C++ visuals a builder can place (label shown in the builder → id used by the page). */
/** how students get into a lab: a session the TA starts, or open any time (a permanent session, still tracked) */
export const LAB_ACCESS = ['TA starts a session', 'Open any time (no session, still tracked)'] as const;
/** typed-answer questions: what the student types and how it is checked */
/** flowchart node: what the student does with the chart (label in the builder → mode) */
export type FlowMode = 'show' | 'trace' | 'fill' | 'draw';
export const FLOW_MODES: Record<string, FlowMode> = {
  'Show it running': 'show',
  'Read it and type the output': 'trace',
  'Fill the empty boxes': 'fill',
  'Draw it yourself': 'draw',
};
export const ANSWER_MODES: Record<string, 'output' | 'value' | 'input'> = {
  'What it prints (the output)': 'output',
  'A value': 'value',
  'What the user types (an input)': 'input',
};

export const CPP_VISUALS: Record<string, string> = {
  'Program logic → code': 'logic',
  'cout & cin: data in and out': 'streams',
  'Which box fits? (data types)': 'types',
  'Whole-number division and %': 'division',
  'floor, ceil and round': 'rounding',
  'x++ or ++x?': 'increment',
  'Median: where does num3 go?': 'median',
  'Characters are numbers (ASCII)': 'ascii',
  'String explorer': 'string',
  'cin >> vs getline': 'getline',
  'Is it an email address?': 'email',
  'Is it a vector <x, y>?': 'vector',
  'A program, piece by piece': 'anatomy',
  'Why int main()?': 'main',
  'The life of a variable': 'variable',
  'Data types: what is really stored': 'typebox',
  'Keyboard → program → screen': 'flow',
  'The toolbox: every function, operator and symbol': 'toolbox',
  'Your first program, line by line': 'first',
};
export type NodeDef = {
  label: string;
  /** one-line description in the palette */
  hint: string;
  /** accent colour of the node header */
  color: string;
  /** short glyph shown on the node */
  glyph: string;
  fields: Field[];
  defaults: Record<string, string>;
  /** the root node: exactly one, cannot be deleted, has no input */
  root?: boolean;
  /** cannot be followed by anything (e.g. the module node is only a root) */
  terminal?: boolean;
  /** lab nodes: the kit it belongs to (missing = core) */
  kit?: Kit;
};

export const LAB_NODES = {
  start: {
    label: 'Lab', hint: 'Lab title, summary and difficulty', color: '#c8ff4d', glyph: '▶', root: true,
    fields: [
      { key: 'title', label: 'Lab title', kind: 'text', max: 120 },
      { key: 'description', label: 'Summary', kind: 'textarea', max: 400 },
      { key: 'difficulty', label: 'Difficulty', kind: 'select', options: ['Beginner', 'Intermediate', 'Advanced'] },
      { key: 'estimatedTime', label: 'Estimated time', kind: 'text', placeholder: '2 hours', max: 40 },
      { key: 'objectives', label: 'Learning objectives', kind: 'lines', help: 'One per line', max: 2000 },
      { key: 'access', label: 'Sessions', kind: 'select', options: [...LAB_ACCESS], help: ALWAYS_OPEN
        ? 'Sessions are off for the whole site: every lab is open any time and tracked. Open any time also lets anyone with the link in, without sign-in or enrolment.'
        : 'Open any time: anyone with the link opens this lab (no sign-in or enrolment), enters a name and student ID and starts straight away — no TA session needed, and their work is still tracked.' },
    ],
    defaults: { title: 'New lab', description: '', difficulty: 'Beginner', estimatedTime: '2 hours', objectives: '', access: LAB_ACCESS[0] },
  },
  part: {
    label: 'Part', hint: 'Big numbered section', color: '#7cb1ff', glyph: '§',
    fields: [{ key: 'title', label: 'Title', kind: 'text', max: 120 }, { key: 'time', label: 'Time', kind: 'text', placeholder: '20 min', max: 20 }],
    defaults: { title: 'New part', time: '20 min' },
  },
  task: {
    label: 'Task', hint: 'Task card with a Done tick (tracked)', color: '#5ee0d2', glyph: '✓',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'time', label: 'Time', kind: 'text', placeholder: '5 min', max: 20 },
      { key: 'body', label: 'Instructions', kind: 'markdown', max: 20000 },
    ],
    defaults: { title: 'New task', time: '5 min', body: 'Describe what the student should do.' },
  },
  text: {
    label: 'Text', hint: 'Markdown paragraph, list, table…', color: '#b8c0cc', glyph: '¶',
    fields: [{ key: 'body', label: 'Markdown', kind: 'markdown', max: 20000 }],
    defaults: { body: 'Write some **markdown** here.' },
  },
  callout: {
    label: 'Callout', hint: 'Note, tip, warning or caution box', color: '#ffb547', glyph: '!',
    fields: [
      { key: 'tone', label: 'Tone', kind: 'select', options: ['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION'] },
      { key: 'body', label: 'Text', kind: 'markdown', max: 4000 },
    ],
    defaults: { tone: 'TIP', body: 'A helpful tip.' },
  },
  checkpoint: {
    label: 'Checkpoint', hint: '“You should now see…” box', color: '#1d8a4a', glyph: '◉',
    fields: [{ key: 'body', label: 'What they should see', kind: 'markdown', max: 4000 }],
    defaults: { body: 'You should now see …' },
  },
  code: {
    label: 'Code', hint: 'Highlighted code block with copy button', color: '#ff8ad8', glyph: '{}',
    fields: [
      { key: 'title', label: 'File name', kind: 'text', placeholder: 'App.tsx', max: 80 },
      { key: 'lang', label: 'Language', kind: 'select', options: ['tsx', 'ts', 'js', 'jsx', 'json', 'bash', 'powershell', 'kotlin', 'swift', 'dart', 'python', 'java', 'html', 'css', 'yaml', 'text'] },
      { key: 'code', label: 'Code', kind: 'code', max: 20000 },
    ],
    defaults: { title: '', lang: 'tsx', code: "export default function App() {\n  return null;\n}" },
  },
  terminal: {
    label: 'Terminal', hint: 'Commands and their output', color: '#8a93a1', glyph: '$', kit: 'mobile',
    fields: [{ key: 'lines', label: 'Lines', kind: 'lines', help: '$ command · # comment · > highlight · other lines are output', max: 4000 }],
    defaults: { lines: '$ npx create-expo-app@latest my-app\n# creates the project folder\n> ✔ Your project is ready!' },
  },
  exercise: {
    label: 'Exercise', hint: 'Live React Native editor, auto-graded', color: '#b69cff', glyph: '⚡', kit: 'mobile',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 2000 },
      { key: 'hint', label: 'Hint', kind: 'textarea', max: 1000 },
      { key: 'starter', label: 'Starter App.tsx', kind: 'code', max: 30000 },
      { key: 'solution', label: 'Solution App.tsx', kind: 'code', max: 30000 },
      { key: 'checks', label: 'Checks', kind: 'checks', max: 4000,
        help: 'One check per line: name :: step; step … Steps: press +, type Ali into Name, expect 1, expect exact 1, not Error, code /useState/ uses useState, wait 300' },
    ],
    defaults: {
      title: 'Counter',
      goal: 'Make the **+** button add 1.',
      hint: 'Call `setCount(count + 1)` in `onPress`.',
      starter: "import { useState } from 'react';\nimport { View, Text, Pressable } from 'react-native';\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>\n      <Text style={{ fontSize: 48 }}>{count}</Text>\n      {/* TODO: make this add 1 */}\n      <Pressable onPress={() => {}}><Text style={{ fontSize: 32 }}>+</Text></Pressable>\n    </View>\n  );\n}\n",
      solution: "import { useState } from 'react';\nimport { View, Text, Pressable } from 'react-native';\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (\n    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>\n      <Text style={{ fontSize: 48 }}>{count}</Text>\n      <Pressable onPress={() => setCount(count + 1)}><Text style={{ fontSize: 32 }}>+</Text></Pressable>\n    </View>\n  );\n}\n",
      checks: 'Starts at 0 :: expect exact 0\n+ adds 1 :: press +; expect exact 1',
    },
  },
  repo: {
    label: 'Repo link', hint: 'Students submit their GitHub link (tracked)', color: '#ff7a6b', glyph: '⎇', kit: 'mobile',
    fields: [], defaults: {},
  },
  image: {
    label: 'Image', hint: 'Screenshot or picture with a caption', color: '#9fd3ff', glyph: '▣',
    fields: [
      { key: 'src', label: 'Image URL (https)', kind: 'text', placeholder: 'https://…/screenshot.png', max: 2000 },
      { key: 'alt', label: 'Alt text', kind: 'text', help: 'What the image shows, for screen readers', max: 300 },
      { key: 'caption', label: 'Caption', kind: 'text', max: 300 },
    ],
    defaults: { src: '', alt: '', caption: '' },
  },
  video: {
    label: 'Video', hint: 'YouTube or Vimeo video', color: '#ff6b8b', glyph: '▷',
    fields: [
      { key: 'url', label: 'Video link', kind: 'text', placeholder: 'https://www.youtube.com/watch?v=…', max: 500 },
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
    ],
    defaults: { url: '', title: '' },
  },
  link: {
    label: 'Link card', hint: 'A tool or resource to open in a new tab', color: '#7ce0a3', glyph: '↗',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'url', label: 'Link (https)', kind: 'text', placeholder: 'https://', max: 2000 },
      { key: 'description', label: 'Description', kind: 'textarea', max: 400 },
      { key: 'cta', label: 'Button label', kind: 'text', placeholder: 'Open', max: 40 },
    ],
    defaults: { title: 'Open the tool', url: 'https://', description: '', cta: 'Open' },
  },
  quiz: {
    label: 'Quick check', hint: 'Multiple-choice question with instant feedback', color: '#ffd166', glyph: '?',
    fields: [
      { key: 'question', label: 'Question', kind: 'textarea', max: 600 },
      { key: 'options', label: 'Options', kind: 'lines', help: 'One per line; start the correct one(s) with *', max: 2000 },
      { key: 'explain', label: 'Explanation (shown after answering)', kind: 'markdown', max: 2000 },
    ],
    defaults: { question: 'Which one is right?', options: '*The right answer\nA wrong answer\nAnother wrong answer', explain: '' },
  },
  prompt: {
    label: 'AI prompt', hint: 'A prompt to copy into ChatGPT (or open it there)', color: '#10a37f', glyph: '✦', kit: 'web',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'tool', label: 'Assistant', kind: 'select', options: ['ChatGPT', 'Claude', 'Gemini', 'Copilot', 'Any AI assistant'] },
      { key: 'prompt', label: 'Prompt', kind: 'textarea', help: 'Write [square brackets] around parts students should replace', max: 8000 },
      { key: 'expect', label: 'What a good answer looks like', kind: 'markdown', max: 3000 },
    ],
    defaults: { title: 'Ask the AI', tool: 'ChatGPT', prompt: 'Write a short welcome paragraph for [my website topic].', expect: '' },
  },
  browser: {
    label: 'Website preview', hint: 'A live web page in a browser frame (desktop / tablet / phone)', color: '#5aa9ff', glyph: '◫', kit: 'web',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'url', label: 'Address bar text', kind: 'text', placeholder: 'mindcare-clinic.com', max: 200 },
      { key: 'html', label: 'Page HTML (with <style>)', kind: 'code', help: 'Runs in a sandbox. CSS animations welcome.', max: 60000 },
      { key: 'height', label: 'Height', kind: 'select', options: ['Short', 'Medium', 'Tall'] },
      { key: 'caption', label: 'Caption', kind: 'text', max: 300 },
    ],
    defaults: { title: '', url: 'my-site.com', html: '<style>body{font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0}</style>\n<h1>Hello!</h1>', height: 'Medium', caption: '' },
  },
  websandbox: {
    label: 'Web sandbox', hint: 'Live HTML/CSS editor with preview — test AI-written code', color: '#ff9f43', glyph: '</>', kit: 'web',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 2000 },
      { key: 'hint', label: 'Hint', kind: 'textarea', max: 1000 },
      { key: 'starter', label: 'Starter HTML', kind: 'code', max: 60000 },
    ],
    defaults: { title: 'Try it', goal: 'Paste the code from ChatGPT and press **Run**.', hint: '', starter: '<style>\n  h1 { color: teal; }\n</style>\n<h1>Paste your code here</h1>' },
  },
  clickpath: {
    label: 'Click path', hint: 'Where to click: Dashboard › Appearance › Editor', color: '#c3a6ff', glyph: '›', kit: 'web',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'steps', label: 'Steps', kind: 'lines', help: 'One click per line', max: 2000 },
    ],
    defaults: { title: '', steps: 'Dashboard\nAppearance\nEditor' },
  },
  cpp: {
    label: 'C++ exercise', hint: 'Live C++ editor with console and memory view; graded by its checks', color: '#4f8fd6', glyph: 'C++', kit: 'cpp',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 3000 },
      { key: 'starter', label: 'Starter code', kind: 'code', max: 20000 },
      { key: 'input', label: 'Keyboard input for Run', kind: 'textarea', help: 'Typed for the student when the program asks (one line per Enter). Leave empty to let them type.', max: 2000 },
      { key: 'checks', label: 'Checks', kind: 'lines', help: 'One per line: name :: in 3 5; expect the product is: 15 — steps: in …, expect …, exact …, not …, code /regex/ message, nocode /regex/ message. No checks = an ungraded playground.', max: 6000 },
      { key: 'hints', label: 'Hints', kind: 'lines', help: 'One per line; students open them one at a time', max: 3000 },
      { key: 'paste', label: 'Pasting code', kind: 'select', options: ['Allowed', 'Blocked'], help: 'Blocked: students type the code themselves, as in the lab test' },
      { key: 'tag', label: 'Source tag', kind: 'text', placeholder: 'Lab 2', help: 'Optional: a small tag that says where the question comes from (e.g. Lab 2, Wk9 sheet, New).', max: 40 },
    ],
    defaults: {
      title: 'Your program', goal: 'Write a program that …', paste: 'Allowed', input: '', hints: '', tag: '',
      starter: '#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << "Hello!\\n";\n    return 0;\n}\n',
      checks: 'Says hello :: expect Hello!',
    },
  },
  cpppredict: {
    label: 'Predict, then run', hint: 'Read the code, choose what happens, then step through it in the memory view', color: '#f78c6c', glyph: '?▶', kit: 'cpp',
    fields: [
      { key: 'question', label: 'Question', kind: 'textarea', max: 800 },
      { key: 'code', label: 'C++ code', kind: 'code', help: 'A whole program, or just the lines inside main (they are wrapped for you).', max: 8000 },
      { key: 'input', label: 'Keyboard input', kind: 'textarea', max: 1000 },
      { key: 'options', label: 'Options', kind: 'lines', help: 'One per line; start the correct one with *', max: 2000 },
      { key: 'explain', label: 'Explanation (after answering)', kind: 'markdown', max: 3000 },
      { key: 'trace', label: 'Step through after answering', kind: 'select', options: ['Yes', 'No'] },
    ],
    defaults: { question: 'What does this program print?', code: 'int x = 3;\nx = x + 2;\ncout << x;', input: '', options: '*5\n3\nx + 2', explain: '', trace: 'Yes' },
  },
  cppanswer: {
    label: 'Type the answer', hint: 'The student types the answer (no options): what the code prints, a value, or an input — checked exactly', color: '#ffb547', glyph: '⌨', kit: 'cpp',
    fields: [
      { key: 'question', label: 'Question', kind: 'textarea', max: 800 },
      { key: 'code', label: 'C++ code', kind: 'code', help: 'A whole program, or just the lines inside main (they are wrapped for you).', max: 8000 },
      { key: 'input', label: 'Keyboard input', kind: 'textarea', help: 'For “what it prints”: what the user types when it runs.', max: 1000 },
      { key: 'mode', label: 'The student types', kind: 'select', options: Object.keys(ANSWER_MODES), help: 'What it prints: checked against the real output of the code. A value: one of the accepted answers. What the user types: the code runs with it and must print the expected output.' },
      { key: 'answers', label: 'Accepted answers', kind: 'lines', help: 'A value: every accepted form, one per line (e.g. 6 and 6.0). What the user types: the output it must produce. Not used for “what it prints”.', max: 1000 },
      { key: 'caps', label: 'Capital letters', kind: 'select', options: ['Count', 'Do not count'], help: 'For “a value” only. Count: A and a are different answers (as in C++). Do not count: for word answers, e.g. ASCII and ascii.' },
      { key: 'explain', label: 'Explanation (after a right answer)', kind: 'markdown', max: 3000 },
      { key: 'tag', label: 'Source tag', kind: 'text', placeholder: 'Wk9 sheet', help: 'Optional: a small tag that says where the question comes from (e.g. Lab 2, Wk9 sheet, New).', max: 40 },
    ],
    defaults: { question: 'What does this program print?', code: 'int x = 3;\nx = x + 2;\ncout << x;', input: '', mode: Object.keys(ANSWER_MODES)[0], answers: '', caps: 'Count', explain: '', tag: '' },
  },
  parsons: {
    label: 'Order the lines', hint: 'Parsons puzzle: put the code blocks in the right order, then run it', color: '#7ce0a3', glyph: '⇅', kit: 'cpp',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 2000 },
      { key: 'code', label: 'The correct program', kind: 'code', help: 'Blank lines split it into cards. Cards that are only #include / using / int main() { / } / return 0; stay fixed.', max: 8000 },
      { key: 'input', label: 'Keyboard input for the check', kind: 'textarea', max: 1000 },
    ],
    defaults: { title: 'Put it in order', goal: '', code: '', input: '' },
  },
  cppvisual: {
    label: 'Visual', hint: 'An animated, interactive explanation: memory, cout/cin, strings, ASCII, rounding…', color: '#5ee0d2', glyph: '◐', kit: 'cpp',
    fields: [
      { key: 'visual', label: 'Visual', kind: 'select', options: Object.keys(CPP_VISUALS) },
      { key: 'text', label: 'Starting value', kind: 'text', help: 'Optional: e.g. the string to explore, or the email to test', max: 200 },
      { key: 'caption', label: 'Caption', kind: 'markdown', max: 1000 },
    ],
    defaults: { visual: Object.keys(CPP_VISUALS)[0], text: '', caption: '' },
  },
  flowchart: {
    label: 'Flowchart', hint: 'A flowchart that runs like a program: watch it run, read it and type the output, fill its boxes, or draw it', color: '#ff8ad8', glyph: '◇', kit: 'cpp',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 3000 },
      { key: 'mode', label: 'The student', kind: 'select', options: Object.keys(FLOW_MODES), help: 'Show: the chart runs step by step. Read: type what it prints for the input. Fill: choose the text of every box written ? from the bank. Draw: draw it from the chart below (usually only Start and End).' },
      { key: 'chart', label: 'Flowchart', kind: 'code', max: 8000,
        help: 'One shape per line: id kind column,row text — kinds start, end, input, output, process, decision (e.g. “d decision 0,2 b = 0?”). Arrows: a -> b -> c, and d -yes-> x, d -no-> y. Write ? as the text of a box to fill.' },
      { key: 'input', label: 'What the user types', kind: 'textarea', help: 'For Show and Read: the input the chart runs with (numbers or words separated by spaces).', max: 1000 },
      { key: 'bank', label: 'Texts to choose from (Fill)', kind: 'lines', help: 'One per line: the right texts and a few wrong ones.', max: 3000 },
      { key: 'solution', label: 'The perfect flowchart (Fill and Draw)', kind: 'code', max: 8000,
        help: 'Shown after the student’s chart passes, or after 3 tries. Same format as the flowchart; it must pass the checks.' },
      { key: 'checks', label: 'Checks (Fill and Draw)', kind: 'lines', max: 4000,
        help: 'One per line, like the C++ checks: name :: in 25; expect 77 — also “not text”, “exact text”, “uses decision”, “uses loop”.' },
    ],
    defaults: { title: 'Flowchart', goal: '', mode: Object.keys(FLOW_MODES)[0], chart: ['s start 0,0 Start', 'e end 0,1 End', 's -> e'].join('\n'), input: '', bank: '', checks: '' },
  },
  aiprompt: {
    label: 'Prompt workbench', hint: 'Students write a prompt; a live scanner lights up each ingredient it has (graded by the rubric)', color: '#00e5ff', glyph: '⌬', kit: 'ai',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 3000 },
      { key: 'starter', label: 'Starting prompt', kind: 'textarea', help: 'The weak prompt students improve (or leave empty for a blank page).', max: 4000 },
      { key: 'rubric', label: 'Ingredients (rubric)', kind: 'lines', max: 4000,
        help: 'One per line: name :: /regex/i :: tip shown while it is missing. Every ingredient found = one check passed.' },
      { key: 'minWords', label: 'Minimum words', kind: 'text', placeholder: '25', max: 4 },
      { key: 'example', label: 'Example of a strong prompt (after it passes)', kind: 'textarea', max: 4000 },
    ],
    defaults: {
      title: 'Write the prompt', goal: 'Turn the vague request into a prompt a coding agent can act on.', starter: 'fix the bug', minWords: '25', example: '',
      rubric: 'Context :: /\\b(file|function|component|src\\/|\\.tsx?|\\.py)\\b/i :: Name the file or function the agent should look at\nGoal :: /\\b(should|must|expected|so that)\\b/i :: Say what should happen when it works',
    },
  },
  agentsim: {
    label: 'Agent run', hint: 'Step through a coding agent session; students decide at each checkpoint (graded)', color: '#b388ff', glyph: '⟳', kit: 'ai',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'Goal', kind: 'markdown', max: 2000 },
      { key: 'script', label: 'Script', kind: 'code', max: 20000,
        help: 'One step per line — user: · think: · read: path · run: command · out: output · edit: path (then + / - lines) · say: · ask: question, then ok: right option :: why and no: wrong option :: why' },
    ],
    defaults: {
      title: 'Watch the agent work', goal: '',
      script: 'user: Add a test for formatPrice\nthink: I should look at the function first.\nread: src/price.ts\nask: The agent wants to run `npm test`. Allow it?\nok: Yes — running tests is safe and gives it feedback :: Tests are how the agent checks its own work.\nno: No — never let an agent run commands :: Read-only agents cannot verify anything.\nrun: npm test\nout: ✓ 12 passed\nsay: Done — added 1 test.',
    },
  },
  aidiff: {
    label: 'Review the AI diff', hint: 'A change an agent made: students flag the lines that are wrong (graded)', color: '#ff4fd8', glyph: '±', kit: 'ai',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'goal', label: 'What the agent was asked', kind: 'markdown', max: 2000 },
      { key: 'file', label: 'File name', kind: 'text', placeholder: 'src/auth.ts', max: 120 },
      { key: 'diff', label: 'Diff', kind: 'code', max: 20000,
        help: 'Lines start with + (added), - (removed) or a space. Put ! in front of a line that is a problem and end it with ## why (the why is shown after the review).' },
    ],
    defaults: { title: 'Review the change', goal: '', file: 'src/app.ts', diff: ' function total(items) {\n-  return items.reduce((a, i) => a + i.price, 0);\n!+  return items.reduce((a, i) => a + i.price, 1); ## Starts at 1, so every total is off by one\n }' },
  },
  aivisual: {
    label: 'AI visual', hint: 'Animated, interactive explanation: the agent loop, the context window, prompt anatomy…', color: '#5cf0ff', glyph: '◈', kit: 'ai',
    fields: [
      { key: 'visual', label: 'Visual', kind: 'select', options: Object.keys(AI_VISUALS) },
      { key: 'caption', label: 'Caption', kind: 'markdown', max: 1000 },
    ],
    defaults: { visual: Object.keys(AI_VISUALS)[0], caption: '' },
  },
  checkin: {
    label: 'Check-in', hint: 'End-of-lab attendance card', color: '#c8ff4d', glyph: '⌖', terminal: true,
    fields: [], defaults: {},
  },
} as const satisfies Record<string, NodeDef>;

export const MODULE_NODES = {
  module: {
    label: 'Module', hint: 'Code, title, term and colour', color: '#c8ff4d', glyph: '◆', root: true,
    fields: [
      { key: 'code', label: 'Module code', kind: 'text', placeholder: '25CSCI40H', max: 20 },
      { key: 'title', label: 'Title', kind: 'text', max: 120 },
      { key: 'term', label: 'Term', kind: 'text', placeholder: '2026–2027 · Semester One', max: 60 },
      { key: 'description', label: 'Description', kind: 'textarea', max: 600 },
      { key: 'color', label: 'Accent colour', kind: 'color' },
      { key: 'faculty', label: 'Faculty', kind: 'text', max: 60, help: 'The faculty whose students this module is for (“all” = every faculty). Choices come from Admin → Catalogue.' },
      { key: 'leader', label: 'Module leader (doctor email)', kind: 'text', placeholder: 'name@bue.edu.eg', max: 200, help: 'Shown on the module page. Their doctor account must use this email.' },
      { key: 'leaderName', label: 'Module leader (name)', kind: 'text', placeholder: 'Prof. Name Surname', max: 120, help: 'Shown on the module page with the email.' },
      { key: 'lecturers', label: 'Also teaching', kind: 'text', placeholder: 'Dr. Name Surname, Eng. Name Surname', max: 400, help: 'Comma-separated names, shown on the module page.' },
      { key: 'open', label: 'Students may pick it as their own module', kind: 'select', options: ['No', 'Yes'], help: 'For optional (elective) modules: Yes lists it in the questions students answer after signing up. Every module is open to everyone either way, unless staff lock its labs (the Lock button on the module page).' },
      { key: 'public', label: 'Anyone with the link (no longer used)', kind: 'select', options: ['No', 'Yes'], help: 'Not used any more: every module is open to everyone unless staff lock its labs with the Lock button on the module page.' },
      { key: 'category', label: 'Category', kind: 'text', max: 40, placeholder: 'Core', help: 'A category from Admin → Catalogue (core: shown to matching students; elective: only to those who choose or are enrolled).' },
      { key: 'years', label: 'Years', kind: 'text', placeholder: 'Year 2, Year 3', help: 'Comma-separated; empty = every year', max: 200 },
      { key: 'semester', label: 'Semester', kind: 'select', options: ['Semester 1', 'Semester 2', 'Both'], help: 'Students see the active semester’s modules first (the admin switches the active semester).' },
      { key: 'specializations', label: 'Specializations', kind: 'text', placeholder: 'Software Engineering, Artificial Intelligence', help: 'Comma-separated; empty = every specialization', max: 600 },
      { key: 'skin', label: 'Design', kind: 'select', options: Object.keys(MODULE_SKINS), help: 'Standard: the platform look. Neon (futuristic): a dark sci-fi design with its own hero, fonts and glow, for this module and its labs.' },
    ],
    defaults: { code: '', title: 'New module', term: '', description: '', color: '#7cb1ff', faculty: DEFAULT_FACULTY, leader: '', category: 'Core', open: 'No', public: 'No', years: '', semester: 'Semester 1', specializations: '', skin: 'Standard' },
  },
  lab: {
    label: 'Lab', hint: 'A lab of this module (double-click to build it)', color: '#7cb1ff', glyph: '⚗',
    fields: [{ key: 'slug', label: 'Lab', kind: 'text', help: 'Linked lab (set automatically)', max: 60 }],
    defaults: { slug: '' },
  },
  divider: {
    label: 'Week', hint: 'Label that groups the labs after it', color: '#8a93a1', glyph: '#',
    fields: [{ key: 'title', label: 'Label', kind: 'text', placeholder: 'Week 3', max: 60 }],
    defaults: { title: 'Week 1' },
  },
} as const satisfies Record<string, NodeDef>;

export type LabNodeType = keyof typeof LAB_NODES;
export type ModuleNodeType = keyof typeof MODULE_NODES;
export type FlowKind = 'lab' | 'module';
export const nodeDefs = (kind: FlowKind): Record<string, NodeDef> => (kind === 'lab' ? LAB_NODES : MODULE_NODES);

/** Every lab node a builder can add (the Lab root is always there). */
export const LAB_NODE_TYPES = (Object.keys(LAB_NODES) as LabNodeType[]).filter((t) => !(LAB_NODES[t] as NodeDef).root);
export const kitOf = (type: string): Kit => ((LAB_NODES as Record<string, NodeDef>)[type]?.kit ?? 'core');
/** Lab node types of these kits (core is always included). */
export const nodesOfKits = (kits: Kit[]): LabNodeType[] => LAB_NODE_TYPES.filter((t) => kitOf(t) === 'core' || kits.includes(kitOf(t)));
/** Quick choices for the admin's per-module component picker. */
export const NODE_PRESETS: Record<string, { label: string; nodes: LabNodeType[] }> = {
  all: { label: 'Everything', nodes: LAB_NODE_TYPES },
  mobile: { label: 'Mobile development', nodes: nodesOfKits(['mobile']) },
  web: { label: 'No-code web & AI', nodes: nodesOfKits(['web']) },
  cpp: { label: 'C++ programming', nodes: nodesOfKits(['cpp']) },
  ai: { label: 'AI for coding', nodes: nodesOfKits(['ai']) },
};
/**
 * A module's allowed lab components, as stored by the admin: known, non-root lab node types in palette order.
 * null / not an array = no restriction (every component). The structural nodes Part and Task are always kept.
 */
export function parseNodeList(input: unknown): LabNodeType[] | null {
  if (!Array.isArray(input)) return null;
  const want = new Set(input.map(String));
  want.add('part');
  want.add('task');
  return LAB_NODE_TYPES.filter((t) => want.has(t));
}
/** The palette for a module: its allowed list, or everything when the admin set none. */
export const allowedLabNodes = (stored: LabNodeType[] | null | undefined): LabNodeType[] => stored ?? LAB_NODE_TYPES;
/**
 * Node types a lab save would ADD although the module no longer allows them: nodes in `after` whose id (with that type) is not in
 * `before` and whose type is not allowed. Nodes that were already in the lab keep working (just not addable).
 * Root and unknown types are ignored (sanitizeFlow deals with those). Returns the distinct offending types.
 */
export function addedDisallowed(before: Flow | null | undefined, after: Flow, allowed: readonly string[] | null | undefined): LabNodeType[] {
  if (!allowed) return [];
  const ok = new Set(allowed);
  const had = new Set((before?.nodes ?? []).map((n) => `${n.id}|${n.type}`)); // same id with a new type counts as added
  const bad = new Set<string>();
  for (const n of after.nodes) if (!had.has(`${n.id}|${n.type}`) && LAB_NODE_TYPES.includes(n.type as LabNodeType) && !ok.has(n.type)) bad.add(n.type);
  return LAB_NODE_TYPES.filter((t) => bad.has(t));
}

/** https only, so staff-written links can't run script (javascript:) or load mixed content. */
export const safeUrl = (v: string | undefined): string | null => {
  try {
    const u = new URL((v ?? '').trim());
    return u.protocol === 'https:' ? u.href : null;
  } catch { return null; }
};
/** A YouTube or Vimeo link → its privacy-friendly embed URL, or null. */
export function videoEmbed(v: string | undefined): string | null {
  const href = safeUrl(v);
  if (!href) return null;
  const u = new URL(href);
  const host = u.hostname.replace(/^www\.|^m\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = u.searchParams.get('v') ?? u.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1] ?? null;
  }
  if (id && /^[A-Za-z0-9_-]{6,20}$/.test(id)) return `https://www.youtube-nocookie.com/embed/${id}`;
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const vid = u.pathname.match(/(\d{5,12})/)?.[1];
    if (vid) return `https://player.vimeo.com/video/${vid}`;
  }
  return null;
}
/** Quiz options: one per line, a leading * marks a correct one. */
export const parseQuizOptions = (text: string) =>
  text.split(/\r?\n/).map((l) => l.trim())
    .map((l) => (l.startsWith('*') ? { text: l.slice(1).trim(), correct: true } : { text: l, correct: false }))
    .filter((o) => o.text) // a lone "*" is not an option
    .slice(0, 8);

/* --------------------------------------------------------------------- flows */

export type FlowNode = { id: string; type: string; x: number; y: number; data: Record<string, string> };
export type FlowEdge = { from: string; to: string };
export type Flow = { nodes: FlowNode[]; edges: FlowEdge[] };
type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** a lab of up to ~400 shapes: Intro to Computing Lab 4 (the whole revision bank) has about 360 */
export const MAX_NODES = 400;
const ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
/** Course pages live in their own folders, so a module or a built-in course lab can't take these addresses. */
export const COURSE_SECTIONS = ['labs', 'coursework', 'project', 'commands', 'tools', 'setup', 'resources', 'troubleshooting', 'extra', 'attendance', 'submit'];
export const RESERVED_MODULE_SLUGS = new Set(['admin', 'api', 'login', 'account', 'modules', 'invite', 'm', 'course', 'search-index', '404', 'runner', 'lab-runtime', 'lab', 'guides', '_astro', ...COURSE_SECTIONS]);

/** "Web Development 2!" → "web-development-2" */
export const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50).replace(/-+$/, '') || 'item';

/** A starter flow: just the root node. */
export function emptyFlow(kind: FlowKind, data: Record<string, string> = {}): Flow {
  const type = kind === 'lab' ? 'start' : 'module';
  const def = nodeDefs(kind)[type];
  return { nodes: [{ id: 'root', type, x: 80, y: 120, data: { ...def.defaults, ...data } }], edges: [] };
}

/**
 * Validates and cleans a flow from the builder: known node types, bounded text, finite positions,
 * exactly one root, edges between existing nodes, at most one outgoing and one incoming edge per node
 * (a flow is a chain), no edge into the root and no self-loops.
 */
export function sanitizeFlow(input: unknown, kind: FlowKind): Result<Flow> {
  const defs = nodeDefs(kind);
  const raw = (input && typeof input === 'object' ? input : {}) as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(raw.nodes)) return { ok: false, error: 'The flow has no nodes.' };
  if (raw.nodes.length > MAX_NODES) return { ok: false, error: `A flow can have at most ${MAX_NODES} nodes.` };
  const nodes: FlowNode[] = [];
  const seen = new Set<string>();
  for (const n of raw.nodes as Record<string, unknown>[]) {
    const id = String(n?.id ?? '');
    const type = String(n?.type ?? '');
    const def = defs[type];
    if (!ID_RE.test(id) || seen.has(id)) return { ok: false, error: 'A node has a missing or duplicate id.' };
    if (!def) return { ok: false, error: `Unknown node type “${type}”.` };
    seen.add(id);
    const data: Record<string, string> = {};
    const src = (n.data && typeof n.data === 'object' ? n.data : {}) as Record<string, unknown>;
    for (const f of def.fields) {
      const v = typeof src[f.key] === 'string' ? (src[f.key] as string) : def.defaults[f.key] ?? '';
      if (f.max && v.length > f.max) return { ok: false, error: `“${f.label}” in a ${def.label} node is longer than ${f.max} characters.` };
      if (f.kind === 'select' && f.options && !f.options.includes(v)) data[f.key] = def.defaults[f.key] ?? f.options[0];
      else if (f.kind === 'color') data[f.key] = /^#[0-9a-f]{6}$/i.test(v) ? v : def.defaults[f.key] ?? '#7cb1ff';
      else data[f.key] = v;
    }
    const pos = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(-20000, Math.min(20000, Math.round(Number(v)))) : 0);
    nodes.push({ id, type, x: pos(n.x), y: pos(n.y), data });
  }
  const roots = nodes.filter((n) => defs[n.type].root);
  if (roots.length !== 1) return { ok: false, error: `A flow needs exactly one ${kind === 'lab' ? 'Lab' : 'Module'} node.` };

  const edges: FlowEdge[] = [];
  const out = new Set<string>();
  const into = new Set<string>();
  for (const e of Array.isArray(raw.edges) ? (raw.edges as Record<string, unknown>[]) : []) {
    const from = String(e?.from ?? '');
    const to = String(e?.to ?? '');
    const a = nodes.find((n) => n.id === from);
    const b = nodes.find((n) => n.id === to);
    if (!a || !b || from === to || defs[b.type].root || defs[a.type].terminal) continue;
    if (out.has(from) || into.has(to)) continue; // a chain: one way out, one way in
    out.add(from);
    into.add(to);
    edges.push({ from, to });
  }
  return { ok: true, value: { nodes, edges } };
}

/** Nodes in reading order: from the root, along the edges (cycles stop the walk). Unconnected nodes are drafts. */
export function orderFlow(flow: Flow, kind: FlowKind): FlowNode[] {
  const defs = nodeDefs(kind);
  const root = flow.nodes.find((n) => defs[n.type]?.root);
  if (!root) return [];
  const next = new Map(flow.edges.map((e) => [e.from, e.to]));
  const byId = new Map(flow.nodes.map((n) => [n.id, n]));
  const order: FlowNode[] = [];
  const seen = new Set<string>();
  for (let cur: FlowNode | undefined = root; cur && !seen.has(cur.id); cur = byId.get(next.get(cur.id) ?? '')) {
    seen.add(cur.id);
    order.push(cur);
  }
  return order;
}

/* ----------------------------------------------------------- exercise checks */

const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');

/** One step of the checks mini-language → a runner Step. */
export function parseStep(src: string): Step | null {
  const s = src.trim();
  let m: RegExpMatchArray | null;
  if ((m = s.match(/^press\s+(.+)$/i))) return { press: unquote(m[1]) };
  if ((m = s.match(/^type\s+(.+?)\s+into\s+(.+)$/i))) return { type: unquote(m[1]), into: unquote(m[2]) };
  if ((m = s.match(/^expect\s+exact\s+(.+)$/i))) return { expectText: unquote(m[1]), exact: true };
  if ((m = s.match(/^expect\s+(.+)$/i))) return { expectText: unquote(m[1]) };
  if ((m = s.match(/^not\s+exact\s+(.+)$/i))) return { expectNoText: unquote(m[1]), exact: true };
  if ((m = s.match(/^not\s+(.+)$/i))) return { expectNoText: unquote(m[1]) };
  if ((m = s.match(/^focused\s+(.+)$/i))) return { expectFocused: unquote(m[1]) };
  if ((m = s.match(/^code\s+\/(.+)\/([gimsuy]*)\s*(.*)$/i))) {
    try { new RegExp(m[1], m[2]); } catch { return null; }
    return { expectCode: m[1], flags: m[2] || undefined, message: m[3].trim() || `Your code should match /${m[1]}/` } as Step;
  }
  if ((m = s.match(/^wait\s+(\d{1,5})$/i))) return { wait: Math.min(5000, Number(m[1])) };
  return null;
}

/** "name :: step; step" lines → runner checks. Reports the first line that doesn't parse. */
export function parseChecks(text: string): Result<Check[]> {
  const checks: Check[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  for (const [i, line] of lines.entries()) {
    const at = line.indexOf('::');
    if (at < 1) return { ok: false, error: `Check line ${i + 1} needs “name :: steps”.` };
    const name = line.slice(0, at).trim();
    const steps: Step[] = [];
    for (const part of line.slice(at + 2).split(';').map((p) => p.trim()).filter(Boolean)) {
      const step = parseStep(part);
      if (!step) return { ok: false, error: `Check “${name}”: don't understand “${part}”.` };
      steps.push(step);
    }
    if (!steps.length) return { ok: false, error: `Check “${name}” has no steps.` };
    checks.push({ name, steps });
  }
  return { ok: true, value: checks };
}

/* ------------------------------------------------------------- compile a lab */

/** A graded item of a lab. RN exercises carry runner checks; C++ items (kind) carry one entry per check, for counting. */
export type Exercise = { title: string; goal?: string; hint?: string; files: Record<string, string>; solution?: Record<string, string>; checks: Check[]; kind?: 'cpp' | 'cpppredict' | 'cppanswer' | 'parsons' | 'aiprompt' | 'agentsim' | 'aidiff' | 'flowchart' };
export type Block =
  | { kind: 'part'; n: string; title: string; time: string }
  | { kind: 'task'; n: string; title: string; time: string; body: string; children: Block[] }
  | { kind: 'text'; body: string }
  | { kind: 'callout'; tone: string; body: string }
  | { kind: 'checkpoint'; body: string }
  | { kind: 'code'; title: string; lang: string; code: string }
  | { kind: 'terminal'; lines: string[] }
  | { kind: 'exercise'; id: string; def: Exercise }
  | { kind: 'repo' }
  | { kind: 'checkin' }
  | { kind: 'image'; src: string; alt: string; caption: string }
  | { kind: 'video'; embed: string; title: string }
  | { kind: 'link'; title: string; url: string; description: string; cta: string }
  | { kind: 'quiz'; id: string; question: string; options: { text: string; correct: boolean }[]; explain: string }
  | { kind: 'prompt'; id: string; title: string; tool: string; prompt: string; expect: string }
  | { kind: 'browser'; id: string; title: string; url: string; html: string; height: 'Short' | 'Medium' | 'Tall'; caption: string }
  | { kind: 'websandbox'; id: string; title: string; goal: string; hint: string; starter: string }
  | { kind: 'clickpath'; title: string; steps: string[] }
  | { kind: 'cpp'; id: string; title: string; goal: string; starter: string; input: string; checks: CppCheck[]; hints: string[]; paste: boolean; tag: string }
  | { kind: 'cpppredict'; id: string; question: string; code: string; input: string; options: { text: string; correct: boolean }[]; explain: string; trace: boolean }
  | { kind: 'cppanswer'; id: string; question: string; code: string; input: string; mode: 'output' | 'value' | 'input'; answers: string[]; ignoreCase: boolean; explain: string; tag: string }
  | { kind: 'parsons'; id: string; title: string; goal: string; code: string; input: string }
  | { kind: 'cppvisual'; id: string; visual: string; text: string; caption: string }
  | { kind: 'flowchart'; id: string; title: string; goal: string; mode: FlowMode; chart: Chart; input: string; bank: string[]; checks: string; solution?: Chart }
  | { kind: 'aiprompt'; id: string; title: string; goal: string; starter: string; rubric: RubricItem[]; minWords: number; example: string }
  | { kind: 'agentsim'; id: string; title: string; goal: string; steps: AgentStep[] }
  | { kind: 'aidiff'; id: string; title: string; goal: string; file: string; lines: DiffLine[] }
  | { kind: 'aivisual'; id: string; visual: string; caption: string };

export type CompiledLab = {
  /** open: students join a permanent session by themselves (no TA session needed) and are still tracked */
  meta: { title: string; description: string; difficulty: string; estimatedTime: string; objectives: string[]; open: boolean };
  blocks: Block[];
  /** MDX-syntax outline (<Part>/<Task>/<Playground>/<RepoSubmit>) for the progress tracker. */
  outline: string;
  exercises: Record<string, Exercise>;
  hasCheckin: boolean;
  /** problems worth showing in the builder (e.g. a check line that doesn't parse) */
  warnings: string[];
};

/** Progress-tracking id of a builder lab: never clashes with file-based labs ("lab-01"). */
export const labKey = (moduleSlug: string, labSlug: string) => `${moduleSlug}--${labSlug}`;
export const splitLabKey = (key: string) => {
  const m = key.match(/^([a-z0-9-]+?)--([a-z0-9-]+)$/);
  return m ? { module: m[1], lab: m[2] } : null;
};
const attrSafe = (s: string) => s.replace(/"/g, '”').replace(/[<>]/g, '');
/** one line of a longer text; cut after a whole word */
const excerptOf = (s: string | undefined, max = 40) => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1), space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '')}…`;
};
/** a question's name in progress tables and statistics: long enough to tell similar questions apart */
const QUESTION_TITLE = 96;

export function compileLab(flow: Flow, key: string): CompiledLab {
  const order = orderFlow(flow, 'lab');
  const start = order[0]?.data ?? {};
  const blocks: Block[] = [];
  const exercises: Record<string, Exercise> = {};
  const warnings: string[] = [];
  const outline: string[] = [];
  let part = 0;
  let taskInPart = 0;
  let task: Extract<Block, { kind: 'task' }> | null = null;
  let hasCheckin = false;
  const push = (b: Block) => (task ? task.children.push(b) : blocks.push(b));

  for (const node of order.slice(1)) {
    const d = node.data;
    switch (node.type) {
      case 'part':
        part++;
        taskInPart = 0;
        task = null;
        blocks.push({ kind: 'part', n: String(part), title: d.title || `Part ${part}`, time: d.time ?? '' });
        outline.push(`<Part n="${part}" title="${attrSafe(d.title || `Part ${part}`)}" time="${attrSafe(d.time ?? '')}" />`);
        break;
      case 'task': {
        if (part === 0) {
          part = 1;
          blocks.push({ kind: 'part', n: '1', title: 'Tasks', time: '' });
          outline.push('<Part n="1" title="Tasks" />');
        }
        taskInPart++;
        const n = `${part}.${taskInPart}`;
        task = { kind: 'task', n, title: d.title || `Task ${n}`, time: d.time ?? '', body: d.body ?? '', children: [] };
        blocks.push(task);
        outline.push(`<Task n="${n}" title="${attrSafe(task.title)}" time="${attrSafe(task.time)}">`);
        break;
      }
      case 'text': push({ kind: 'text', body: d.body ?? '' }); break;
      case 'callout': push({ kind: 'callout', tone: d.tone || 'TIP', body: d.body ?? '' }); break;
      case 'checkpoint': push({ kind: 'checkpoint', body: d.body ?? '' }); break;
      case 'code': push({ kind: 'code', title: d.title ?? '', lang: d.lang || 'text', code: d.code ?? '' }); break;
      case 'terminal': push({ kind: 'terminal', lines: (d.lines ?? '').split(/\r?\n/).filter((l) => l.length) }); break;
      case 'exercise': {
        const id = `${key}--${node.id}`;
        const checks = parseChecks(d.checks ?? '');
        if (!checks.ok) warnings.push(`Exercise “${d.title}”: ${checks.error}`);
        const def: Exercise = {
          title: d.title || 'Exercise', goal: d.goal || undefined, hint: d.hint || undefined,
          files: { 'App.tsx': d.starter ?? '' }, solution: d.solution ? { 'App.tsx': d.solution } : undefined,
          checks: checks.ok ? checks.value : [],
        };
        exercises[id] = def;
        push({ kind: 'exercise', id, def });
        if (def.checks.length) outline.push(`<Playground ex="${id}" />`);
        else warnings.push(`Exercise “${def.title}” has no checks, so it is shown as a live demo and not graded.`);
        break;
      }
      case 'repo':
        task = null;
        blocks.push({ kind: 'repo' });
        outline.push('<RepoSubmit />');
        break;
      case 'checkin':
        task = null;
        hasCheckin = true;
        blocks.push({ kind: 'checkin' });
        break;
      case 'image': {
        // Bundled teaching assets are served locally; keep other image URLs HTTPS-only.
        const local = /^\/guides\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+\.(?:png|jpe?g|webp|svg)$/i.test(d.src ?? '');
        const src = local ? d.src : safeUrl(d.src);
        if (!src) { warnings.push('An Image node needs an https:// image URL or a bundled /guides/ image path.'); break; }
        if (!(d.alt ?? '').trim()) warnings.push(`Image “${d.caption || src}” has no alt text.`);
        push({ kind: 'image', src, alt: d.alt ?? '', caption: d.caption ?? '' });
        break;
      }
      case 'video': {
        const embed = videoEmbed(d.url);
        if (!embed) { warnings.push(`Video “${d.title || d.url}”: use a YouTube or Vimeo https link.`); break; }
        push({ kind: 'video', embed, title: d.title || 'Video' });
        break;
      }
      case 'link': {
        const url = safeUrl(d.url);
        if (!url) { warnings.push(`Link card “${d.title}” needs an https:// link.`); break; }
        push({ kind: 'link', title: d.title || url, url, description: d.description ?? '', cta: d.cta || 'Open' });
        break;
      }
      case 'quiz': {
        const options = parseQuizOptions(d.options ?? '');
        if (options.length < 2 || !options.some((o) => o.correct)) { warnings.push(`Quick check “${excerptOf(d.question)}” needs 2+ options and one starting with *.`); break; }
        push({ kind: 'quiz', id: `${key}--${node.id}`, question: d.question ?? '', options, explain: d.explain ?? '' });
        break;
      }
      case 'prompt':
        if (!(d.prompt ?? '').trim()) { warnings.push(`AI prompt “${d.title}” is empty.`); break; }
        push({ kind: 'prompt', id: `${key}--${node.id}`, title: d.title || 'Ask the AI', tool: d.tool || 'ChatGPT', prompt: d.prompt ?? '', expect: d.expect ?? '' });
        break;
      case 'browser':
        push({ kind: 'browser', id: `${key}--${node.id}`, title: d.title ?? '', url: d.url ?? '', html: d.html ?? '', height: (['Short', 'Medium', 'Tall'].includes(d.height) ? d.height : 'Medium') as 'Short' | 'Medium' | 'Tall', caption: d.caption ?? '' });
        break;
      case 'websandbox':
        push({ kind: 'websandbox', id: `${key}--${node.id}`, title: d.title || 'Web sandbox', goal: d.goal ?? '', hint: d.hint ?? '', starter: d.starter ?? '' });
        break;
      case 'clickpath': {
        const steps = (d.steps ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (steps.length) push({ kind: 'clickpath', title: d.title ?? '', steps });
        break;
      }
      case 'cpp': {
        const id = `${key}--${node.id}`;
        const parsed = parseCppChecks(d.checks ?? '');
        if (!parsed.ok) warnings.push(`C++ exercise “${d.title}”: ${parsed.error}`);
        const checks = parsed.ok ? parsed.value : [];
        const title = d.title || 'C++ exercise';
        push({
          kind: 'cpp', id, title, goal: d.goal ?? '', starter: d.starter ?? '', input: d.input ?? '', checks,
          hints: (d.hints ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean), paste: d.paste !== 'Blocked', tag: (d.tag ?? '').trim(),
        });
        if (checks.length) {
          exercises[id] = { kind: 'cpp', title, goal: d.goal || undefined, files: { 'main.cpp': d.starter ?? '' }, checks: checks.map((c) => ({ name: c.name, steps: [] })) };
          outline.push(`<Playground ex="${id}" />`);
        }
        break;
      }
      case 'cpppredict': {
        const id = `${key}--${node.id}`;
        const options = parseQuizOptions(d.options ?? '');
        if (options.length < 2 || !options.some((o) => o.correct)) { warnings.push(`Predict “${excerptOf(d.question)}” needs 2+ options and one starting with *.`); break; }
        push({ kind: 'cpppredict', id, question: d.question ?? '', code: d.code ?? '', input: d.input ?? '', options, explain: d.explain ?? '', trace: d.trace !== 'No' });
        exercises[id] = { kind: 'cpppredict', title: excerptOf(d.question, QUESTION_TITLE) || 'Predict', files: { 'main.cpp': d.code ?? '' }, checks: [{ name: 'Right prediction', steps: [] }] };
        outline.push(`<Playground ex="${id}" />`);
        break;
      }
      case 'cppanswer': {
        const id = `${key}--${node.id}`;
        const mode = ANSWER_MODES[d.mode ?? ''] ?? 'output';
        const answers = (d.answers ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (!(d.question ?? '').trim()) { warnings.push('A “Type the answer” question has no question text.'); break; }
        if (mode !== 'output' && !answers.length) { warnings.push(`“${excerptOf(d.question)}” needs at least one accepted answer.`); break; }
        if (mode !== 'value' && !(d.code ?? '').trim()) { warnings.push(`“${excerptOf(d.question)}” needs the C++ code it is about.`); break; }
        push({ kind: 'cppanswer', id, question: d.question ?? '', code: d.code ?? '', input: d.input ?? '', mode, answers, ignoreCase: mode === 'value' && d.caps === 'Do not count', explain: d.explain ?? '', tag: (d.tag ?? '').trim() });
        // many questions read “What does this print?”: the first line of their code tells them apart in the TA's statistics
        const firstLine = (d.code ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
        const title = [excerptOf((d.question ?? '').replace(/[*`]/g, ''), QUESTION_TITLE), firstLine && excerptOf(firstLine)].filter(Boolean).join(' · ');
        exercises[id] = { kind: 'cppanswer', title: title || 'Type the answer', files: { 'main.cpp': d.code ?? '' }, checks: [{ name: 'Right answer', steps: [] }] };
        outline.push(`<Playground ex="${id}" />`);
        break;
      }
      case 'parsons': {
        const id = `${key}--${node.id}`;
        if (!(d.code ?? '').trim()) { warnings.push(`Order the lines “${d.title}” has no code.`); break; }
        const title = d.title || 'Put it in order';
        push({ kind: 'parsons', id, title, goal: d.goal ?? '', code: d.code ?? '', input: d.input ?? '' });
        exercises[id] = { kind: 'parsons', title, files: { 'main.cpp': d.code ?? '' }, checks: [{ name: 'Right order', steps: [] }] };
        outline.push(`<Playground ex="${id}" />`);
        break;
      }
      case 'aiprompt': {
        const id = `${key}--${node.id}`;
        const rubric = parseRubric(d.rubric ?? '');
        if (!rubric.ok) { warnings.push(`Prompt workbench “${d.title}”: ${rubric.error}`); break; }
        if (!rubric.value.length) { warnings.push(`Prompt workbench “${d.title}” needs at least one ingredient.`); break; }
        const title = d.title || 'Prompt workbench';
        const minWords = Math.max(0, Math.min(500, parseInt(d.minWords ?? '', 10) || 0));
        push({ kind: 'aiprompt', id, title, goal: d.goal ?? '', starter: d.starter ?? '', rubric: rubric.value, minWords, example: d.example ?? '' });
        exercises[id] = { kind: 'aiprompt', title, files: { 'prompt.md': d.starter ?? '' }, checks: rubric.value.map((r) => ({ name: r.name, steps: [] })) };
        outline.push(`<Playground ex="${id}" />`);
        break;
      }
      case 'agentsim': {
        const id = `${key}--${node.id}`;
        const script = parseAgentScript(d.script ?? '');
        if (!script.ok) { warnings.push(`Agent run “${d.title}”: ${script.error}`); break; }
        const title = d.title || 'Agent run';
        push({ kind: 'agentsim', id, title, goal: d.goal ?? '', steps: script.value });
        const asks = script.value.filter((s) => s.kind === 'ask');
        if (asks.length) {
          exercises[id] = { kind: 'agentsim', title, files: {}, checks: asks.map((a, i) => ({ name: `Decision ${i + 1}`, steps: [] })) };
          outline.push(`<Playground ex="${id}" />`);
        }
        break;
      }
      case 'aidiff': {
        const id = `${key}--${node.id}`;
        const lines = parseDiff(d.diff ?? '');
        const bugs = lines.filter((l) => l.bug).length;
        if (!lines.length) { warnings.push(`Review the AI diff “${d.title}” has no diff.`); break; }
        if (!bugs) warnings.push(`Review the AI diff “${d.title}” has no line marked with ! — nothing to find.`);
        const title = d.title || 'Review the change';
        push({ kind: 'aidiff', id, title, goal: d.goal ?? '', file: d.file ?? '', lines });
        if (bugs) {
          exercises[id] = { kind: 'aidiff', title, files: {}, checks: [...lines.filter((l) => l.bug).map((_, i) => ({ name: `Problem ${i + 1}`, steps: [] })), { name: 'No false alarms', steps: [] }] };
          outline.push(`<Playground ex="${id}" />`);
        }
        break;
      }
      case 'aivisual': {
        const visual = AI_VISUALS[d.visual ?? ''];
        if (!visual) { warnings.push(`AI visual “${d.visual}” is not available.`); break; }
        push({ kind: 'aivisual', id: `${key}--${node.id}`, visual, caption: d.caption ?? '' });
        break;
      }
      case 'cppvisual': {
        const visual = CPP_VISUALS[d.visual ?? ''];
        if (!visual) { warnings.push(`Visual “${d.visual}” is not available.`); break; }
        push({ kind: 'cppvisual', id: `${key}--${node.id}`, visual, text: d.text ?? '', caption: d.caption ?? '' });
        break;
      }
      case 'flowchart': {
        const id = `${key}--${node.id}`;
        const title = d.title || 'Flowchart';
        const mode = FLOW_MODES[d.mode ?? ''] ?? 'show';
        const chart = parseChart(d.chart ?? '');
        if (!chart.ok) { warnings.push(`Flowchart “${title}” (${node.id}): ${chart.error}`); break; }
        const checks = parseFlowChecks(d.checks ?? '');
        if (!checks.ok) { warnings.push(`Flowchart “${title}”: ${checks.error}`); break; }
        if ((mode === 'fill' || mode === 'draw') && !checks.value.length) { warnings.push(`Flowchart “${title}” needs checks to mark the student's chart.`); break; }
        const bank = (d.bank ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (mode === 'fill' && !bank.length) { warnings.push(`Flowchart “${title}” needs texts to choose from.`); break; }
        if (mode === 'show' || mode === 'trace') {
          const run = runChart(chart.value, d.input ?? '');
          if (!run.ok) { warnings.push(`Flowchart “${title}” does not run: ${run.error?.message}`); break; }
        }
        let solution: Chart | undefined;
        if ((d.solution ?? '').trim()) {
          const sol = parseChart(d.solution ?? '');
          if (!sol.ok) { warnings.push(`Flowchart “${title}”: the perfect flowchart: ${sol.error}`); break; }
          // the perfect flowchart must pass its own checks
          const failed = checkChart(sol.value, checks.value).filter((r) => !r.pass);
          if (failed.length) { warnings.push(`Flowchart “${title}”: the perfect flowchart fails “${failed[0].name}”: ${failed[0].message}`); break; }
          solution = sol.value;
        }
        push({ kind: 'flowchart', id, title, goal: d.goal ?? '', mode, chart: chart.value, input: d.input ?? '', bank, checks: d.checks ?? '', ...(solution ? { solution } : {}) });
        if (mode !== 'show') {
          exercises[id] = { kind: 'flowchart', title, goal: d.goal || undefined, files: { 'flowchart.txt': d.chart ?? '' },
            checks: mode === 'trace' ? [{ name: 'Right output', steps: [] }] : checks.value.map((c) => ({ name: c.name, steps: [] })) };
          outline.push(`<Playground ex="${id}" />`);
        }
        break;
      }
    }
  }
  const objectives = (start.objectives ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return {
    meta: { title: start.title || 'Untitled lab', description: start.description ?? '', difficulty: start.difficulty || 'Beginner', estimatedTime: start.estimatedTime ?? '', objectives, open: start.access === LAB_ACCESS[1] },
    blocks, outline: outline.join('\n'), exercises, hasCheckin, warnings,
  };
}

/** Module flow → the module card data and its labs in order, with week labels. */
export function compileModule(flow: Flow): { meta: Record<string, string>; items: ({ kind: 'lab'; slug: string } | { kind: 'week'; title: string })[] } {
  const order = orderFlow(flow, 'module');
  type Item = { kind: 'lab'; slug: string } | { kind: 'week'; title: string };
  const items = order.slice(1).flatMap((n): Item[] =>
    n.type === 'lab' && SLUG_RE.test(n.data.slug ?? '') ? [{ kind: 'lab' as const, slug: n.data.slug }]
      : n.type === 'divider' ? [{ kind: 'week' as const, title: n.data.title || 'Week' }] : []);
  return { meta: order[0]?.data ?? {}, items };
}

/** The module leader's email named on a module flow's root node (trimmed, lower case; '' when none). */
export const flowLeader = (flow: Flow) => (compileModule(flow).meta.leader ?? '').trim().toLowerCase();
/** Saving a module canvas changes who leads it (and so who holds the leader role) when this is true. */
export const leaderChanged = (before: Flow, after: Flow) => flowLeader(before) !== flowLeader(after);

/* -------------------------------------------------------------- assessment */

export type AssessmentItem = { label: string; weight: number; detail: string };

/** A module's assessment, set by its module leader: 1–10 components whose weights add up to 100%. */
export function parseAssessment(input: unknown): Result<AssessmentItem[]> {
  const list = Array.isArray(input) ? input : [];
  if (!list.length) return { ok: false, error: 'Add at least one assessment component.' };
  if (list.length > 10) return { ok: false, error: 'Use at most 10 components.' };
  const items: AssessmentItem[] = [];
  for (const raw of list as Record<string, unknown>[]) {
    const label = String(raw?.label ?? '').trim().replace(/\s+/g, ' ');
    const detail = String(raw?.detail ?? '').trim();
    const weight = Number(raw?.weight);
    if (!label || label.length > 60) return { ok: false, error: 'Each component needs a name (up to 60 characters).' };
    if (detail.length > 200) return { ok: false, error: `Keep the description of “${label}” under 200 characters.` };
    if (!Number.isInteger(weight) || weight < 1 || weight > 100) return { ok: false, error: `“${label}” needs a whole-number weight from 1 to 100.` };
    items.push({ label, weight, detail });
  }
  const total = items.reduce((a, i) => a + i.weight, 0);
  if (total !== 100) return { ok: false, error: `The weights add up to ${total}%. They must add up to 100%.` };
  return { ok: true, value: items };
}
