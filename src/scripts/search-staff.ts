/** The admin pages in search. Loaded only for staff; the pages themselves check who is asking. */
import type { SearchItem } from '@/lib/platform/search';

const page = (t: string, d: string, u: string, s = ''): SearchItem => ({ k: 'Staff', t, d, u, s });
export const STAFF_PAGES: SearchItem[] = [
  page('Admin home', 'Everything for the teaching team', '/admin', 'dashboard'),
  page('Project discussion', 'Run and mark the discussions', '/admin/discussion?module=mobile-development', 'oral viva demo schedule rubric'),
  page('Marks still missing', 'Empty discussion marks, group by group', '/admin/discussion?module=mobile-development#missing', 'not complete empty grades'),
  page('Coursework sheet', 'Every student’s coursework marks, live', '/coursework-sheet?module=mobile-development', 'grades excel csv results'),
  page('Question bank', 'Questions and answers for each project', '/admin/question-bank?module=mobile-development'),
  page('Marking', 'Mark the hand-ins', '/admin/marking', 'phase 1 phase 2 grade feedback'),
  page('Submissions', 'Files the students handed in', '/admin/project', 'hand in zip upload groups'),
  page('Attendance', 'Who came to which lab', '/admin/sessions', 'sessions check in present'),
  page('Absence warnings', 'Students who missed too many labs', '/admin/attendance', 'barred warning'),
  page('Lab progress', 'What each student has solved', '/admin/progress', 'exercises students help'),
  page('Statistics', 'How a class is doing, lab by lab', '/admin/stats', 'charts difficulty'),
  page('Banners', 'Messages at the top of a module', '/admin/banner/mobile-development', 'announcement notice'),
  page('All modules & builder', 'Create and edit modules and labs', '/admin/builder', 'canvas new lab'),
  page('Course content', 'Edit Mobile Development’s pages', '/admin/cms', 'cms text'),
  page('Catalogue', 'Faculties, years and semesters', '/admin/catalogue'),
  page('Accounts & roles', 'Staff and student accounts', '/admin/accounts', 'users permissions'),
  page('Password requests', 'Approve a new password', '/admin/password-resets', 'reset forgot'),
];
