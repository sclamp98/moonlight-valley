    /* touch device? (?mobile=1 / ?mobile=0 forces it, for testing).  Read by mobile.js and hall.js. */
    (function () { var q = location.search, m = window.matchMedia;
      window.MV_MOBILE = /[?&]mobile=1/.test(q) ? true : /[?&]mobile=0/.test(q) ? false : !!(m && m("(pointer: coarse)").matches && !(m("(any-pointer: fine)").matches && m("(hover: hover)").matches)); })();
