// The Training Docs tile: a Drive folder for each kind of training, as picture tiles (library-ui.js does the work).
// Anyone can suggest a document; it's checked by those who approve training documents before it's added.
import { makeLibraryUi } from './library-ui.js';

const ui = makeLibraryUi({
  key: 'td', route: '#/trainingdocs', api: '/api/trainingdocs', title: 'Training Docs', allLabel: 'All training', topHeading: 'Kinds of training',
  searchPlaceholder: 'Search training documents, tags…', tagPlaceholder: 'Machine, procedure, course…',
  descPlaceholder: 'What it covers and who it\'s for', folderLabel: 'Kind of training (and folder)',
  noFolders: 'No kinds of training have been set up yet. An admin adds them, each with its Drive folder, in this tile\'s settings.',
  review: true, suggestTitle: 'Suggest a training document',
  suggestNote: 'It\'s checked by Management before it\'s added to Training Docs and its Drive folder. You\'ll see here whether it\'s been approved.',
  settingsKind: 'types',
});
export const { init, render, settingsRender, kindOf } = ui;
