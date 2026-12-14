/** Octane and React hold a resolved Suspense reveal back this long (measured in the spike). */
export const SUSPENSE_REVEAL_MS = 300;
/** Minimum wait after hydrating server HTML that has Suspense boundaries: reveal delay plus margin (spike used ~450). */
export const HYDRATION_SETTLE_MS = SUSPENSE_REVEAL_MS + 150;
/** Hydration is done when the container's HTML has not changed for this long. */
export const HYDRATION_QUIET_MS = 100;
/** Poll interval while waiting for the quiet period. */
export const HYDRATION_POLL_MS = 25;
/** Give up waiting (and say so) after this long. */
export const HYDRATION_MAX_MS = 5000;
/** A server render that has not finished by now is waiting on data that never arrives. */
export const SERVER_RENDER_TIMEOUT_MS = 5000;
/** Markers of an Octane Suspense boundary in server HTML (<!--[$!s0-->, <!--[$:0-->) and its seed payload. */
export const SUSPENSE_MARKER = /<!--\[\$[!:]|data-octane-suspense-seeds/;
