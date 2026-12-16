// The Content Library tile: the Marketing team's Drive folder as picture tiles (library-ui.js does the work).
import { makeLibraryUi } from './library-ui.js';

const ui = makeLibraryUi({
  key: 'cl', route: '#/content', api: '/api/content', title: 'Content Library', uploadTo: 'the Content Library', allLabel: 'All content', topHeading: 'Categories',
  searchPlaceholder: 'Search brochures, photos, videos, tags…', tagPlaceholder: 'Product, customer, campaign…',
  descPlaceholder: 'What it is and where it\'s been used', folderLabel: 'Folder', settingsKind: 'root',
});
export const { init, render, settingsRender, kindOf } = ui;
