// A browser for the page's tests: imported first by each of them, before Preact and Testing Library read the DOM.
import { after } from 'node:test';

import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://127.0.0.1:4000/#token=t0k', settings: { disableCSSFileLoading: true } });
document.body.innerHTML = '<div id="app"></div>';
// happy-dom's own timers would keep the test process alive.
after(() => GlobalRegistrator.unregister());
