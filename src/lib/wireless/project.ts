/**
 * WIRELESS NETWORKS (26CSCN21H) — the final project: brief, deliverables, weights and the discussion marking scheme.
 * The project discussion (Admin → Project discussion, module "wireless") starts from this scheme, and the coursework
 * sheet combines it with the proposal grade the way the module distributes them:
 *   Module = Proposal 20% + Final project 40% + Unseen exam 40%   (coursework = proposal + final project = 60%)
 *   Final project /100 = Final report & discussion 70 + Presentation & demo 30   (coursework brief, Assessment criteria)
 * Individual project: every student is a discussion "group" of one. No student data lives here (the repo is public):
 * students, their proposal grades and slots are entered by staff and stored in the database.
 */
import type { AiPolicy, Criterion } from '../discussion/core.ts';

export const WIRELESS_MODULE = 'wireless';

export const project = {
  title: 'Individual simulation project',
  aim: 'Investigate a simple wireless networking problem with a small simulation. Review two relevant research papers, build one simulation, compare its results under two clearly defined conditions, and explain what the results show and the limits of the model.',
  topics: ['AI-based networking', 'Vehicle-to-everything (V2X) networking', 'Quality of service in wireless networks', 'Mobile cloud computing in 5G', 'Wireless software-defined networking'],
  tasks: [
    'Choose one topic and one focused question, e.g. how does increasing the number of wireless users affect throughput?',
    'Review two (or three) peer-reviewed journal or conference papers from the five years before submission. The main papers address the same problem with different techniques; surveys and single-technology performance studies are supporting references only.',
    'Implement one manageable simulation in Python, Java or a network simulator. A simple custom simulator is fine if its assumptions are explained.',
    'Run the same simulation under two conditions, changing one factor only (number of users, traffic load or node speed).',
    'Measure two relevant metrics (throughput, packet delivery ratio or average delay) and present at least two clearly labelled graphs.',
  ],
  deliverables: [
    { title: 'Final report', detail: 'About 1,200 words (excluding references, tables and figure captions): problem and aim, review of the papers, simulation design and assumptions, test settings, results and graphs, explanation, limitations and conclusion, with citations and references. Graphs label axes, units, legends and test conditions; the random seed or repeated runs are stated.' },
    { title: 'PowerPoint presentation', detail: 'A short slide deck (problem, papers, design, settings, results, conclusion) presented in the Week 12 discussion, followed by a live demonstration of the simulation and questions on the code, settings, results and individual contribution.' },
  ],
  schedule: [
    { when: 'Before implementation', what: 'Proposal marked with written feedback (20% of the module). Act on the feedback in the final report.' },
    { when: 'Wednesday, Week 10', what: 'Submit the final report and the PowerPoint presentation on e-learning, with the Turnitin report (AI not more than 20%, similarity not more than 15%).' },
    { when: 'Week 12', what: 'Individual 15-minute discussion: about 8 minutes of slides and live demo, then about 7 minutes of questions. Book your slot below.' },
  ],
  rules: [
    'This is an individual assignment. Cite every paper and any external or adapted code.',
    'Attendance at the Week 12 discussion is required: an absent student scores 0 for the presentation & demo part.',
    'Turnitin above 20% AI or 15% similarity is referred under the General Academic Regulations.',
    'Feedback is given in the discussion.',
  ],
} as const;

/** Module weights (percent of the module) and the final project's split (marks out of 100). */
export const WEIGHTS = { proposal: 20, finalProject: 40, exam: 40, report: 70, presentation: 30, proposalOutOf: 10 } as const;

export const REPORT = 'Final report & discussion';
export const PRESENTATION = 'Presentation & demo';

const band = (excellent: string, good: string, satisfactory: string, poor: string) =>
  `Excellent (80-100%): ${excellent}\nGood (60-79%): ${good}\nSatisfactory (40-59%): ${satisfactory}\nPoor / missing (0-39%): ${poor}`;

/** The discussion marking scheme: 8 report components (/70) and 4 presentation components (/30). */
export const WIRELESS_RUBRIC: Criterion[] = [
  { group: REPORT, scope: 'group', label: 'R1 Problem, aim & research question', max: 5, guidance: `A clear wireless-networking problem from a permitted area and one focused, testable question.\n${band('precise, well-motivated problem; focused, testable question tied to the papers', 'clear problem and question, minor vagueness', 'problem stated but broad; question not clearly testable', 'no clear problem or question, or outside the topic areas')}` },
  { group: REPORT, scope: 'group', label: 'R2 Review of research papers', max: 10, guidance: `Two (up to three) recent peer-reviewed papers on the same problem with different techniques; compared critically; proposal feedback acted on.\n${band('both papers suitable and recent; critical comparison linked to the simulation', 'suitable papers, accurate summary, some comparison', 'descriptive only, or one paper weak, off-topic or a survey', 'papers missing, old, not peer-reviewed or off-topic; feedback ignored')}` },
  { group: REPORT, scope: 'group', label: 'R3 Simulation design & assumptions', max: 10, guidance: `The model represents a real wireless behaviour (contention, collisions, mobility, channel loss); parameters, assumptions and simplifications stated; tool choice explained.\n${band('sound, well-justified model with every key assumption explicit', 'reasonable model, most assumptions stated', 'loosely wireless, or assumptions mostly unstated', 'no identifiable wireless model or design')}` },
  { group: REPORT, scope: 'group', label: 'R4 Working simulation & reproducibility', max: 15, guidance: `The simulation works and is evidenced in the report (design, key code excerpts or screenshots, settings, saved results) and run live in the demo; seed or repeated runs stated; external or adapted code cited.\n${band('works first time in the demo, results reproducible and match the report', 'works with minor issues; evidence mostly adequate', 'works only partly, or seed / evidence missing', 'does not work, or the work is not the student\'s own')}` },
  { group: REPORT, scope: 'group', label: 'R5 Test settings & fair comparison', max: 10, guidance: `The same simulation under two clearly defined conditions changing ONE factor; all other settings fixed and listed in a settings table.\n${band('exactly one factor changed; complete settings table', 'fair comparison with small gaps in the settings', 'other factors also change, or settings unclear', 'only one condition, or no meaningful comparison')}` },
  { group: REPORT, scope: 'group', label: 'R6 Results & graphs', max: 8, guidance: `Two relevant metrics and at least two graphs with labelled axes, units, legends and conditions.\n${band('two or more metrics; professional, fully labelled graphs', 'two metrics and two graphs, minor labelling gaps', 'one metric or one graph, or poor labelling', 'no usable results or graphs')}` },
  { group: REPORT, scope: 'group', label: 'R7 Interpretation, limitations & conclusion', max: 8, guidance: `Explains why the results differ (wireless theory and the papers), states the model's limitations and answers the question.\n${band('insightful, theory-based explanation; honest limitations', 'sensible explanation and limitations', 'mostly describes the graphs; superficial limitations', 'no interpretation, limitations or conclusion')}` },
  { group: REPORT, scope: 'group', label: 'R8 Report quality, citations & referencing', max: 4, guidance: `About 1,200 words; all required sections; consistent citations and references; clear academic writing.\n${band('well written, within the word count, flawless referencing', 'minor writing or referencing slips', 'weak structure, far off the word count, or inconsistent referencing', 'no references, or unreadable')}` },
  { group: PRESENTATION, scope: 'group', label: 'D1 PowerPoint slides: structure & clarity', max: 6, guidance: `Short deck covering problem, papers, design, settings, results and conclusion with readable graphs; about 8 minutes with the demo.\n${band('clear, well-paced, professional, within time', 'clear with minor pacing or design issues', 'disorganised or hard to follow, or well over time', 'no slides or no presentation')}` },
  { group: PRESENTATION, scope: 'group', label: 'D2 Live demonstration', max: 8, guidance: `Runs the simulation live, shows both conditions and how the results and graphs are produced. Ask for one live parameter change.\n${band('smooth live run of both conditions; output matches the report', 'runs, with minor issues or partly live', 'demo largely fails, or pre-recorded only', 'no working demo')}` },
  { group: PRESENTATION, scope: 'group', label: 'D3 Explanation of code, settings & results', max: 8, guidance: `Walks through the key code, parameters and assumptions and explains why the results differ.\n${band('confident, accurate explanation of every part of their own code', 'explains most parts correctly', 'vague explanation of their own code', 'cannot explain the code (refer for an authorship check)')}` },
  { group: PRESENTATION, scope: 'group', label: 'D4 Answers to questions & own contribution', max: 8, guidance: `Answers questions on wireless concepts, design choices, limitations and their own contribution.\n${band('correct, well-reasoned answers showing deep understanding', 'mostly correct answers', 'struggles with several questions', 'cannot answer basic questions')}` },
];

/** No mark deductions for AI here: the brief refers Turnitin AI above 20% under the academic regulations instead. */
export const WIRELESS_AI_POLICY: AiPolicy = { threshold: 100, step: 10, perStep: 0, cap: 0, explain: 0 };
