// Shared by the Sales page (server) and its list (client): a value exported from a "use client"
// file would reach server code as a client reference, not the string.

/** How many missed orders there were when the red "missed their day" banner was closed. */
export const MISSED_HIDDEN_COOKIE = "fp_missed_hidden";
