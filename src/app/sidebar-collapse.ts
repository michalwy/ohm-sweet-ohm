/**
 * The workspace sidebar's collapsed state (#76), remembered by this browser. It is a class on <html>,
 * so a script can set it before the first paint and the page never opens at the wrong width; the
 * styles are Tailwind's `sidebar-collapsed:` variant (`globals.css`).
 */

export const SIDEBAR_COLLAPSED_CLASS = "sidebar-collapsed";
export const SIDEBAR_STORAGE_KEY = "oso:sidebar";
export const SIDEBAR_COLLAPSED_VALUE = "collapsed";

/** Runs in <head>. Without access to the storage the sidebar opens expanded. */
export const SIDEBAR_COLLAPSE_SCRIPT = `(function(){try{if(localStorage.getItem('${SIDEBAR_STORAGE_KEY}')==='${SIDEBAR_COLLAPSED_VALUE}'){document.documentElement.classList.add('${SIDEBAR_COLLAPSED_CLASS}');}}catch(e){}})();`;
