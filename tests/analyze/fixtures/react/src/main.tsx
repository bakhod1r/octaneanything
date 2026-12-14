import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
flushSync(() => {});
createRoot(document.body).render(null);
