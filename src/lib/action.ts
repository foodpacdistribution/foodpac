import { AuthError } from "./auth/dal";
import { FieldError, UserError } from "./planning";
import { reportError } from "./report-error";

/** `field`: the name of the form field the error is about, when it's one field's. */
export type ActionResult<T = undefined> = { ok: true; message?: string; data?: T } | { ok: false; error: string; field?: string };

/** Runs a server action body and turns expected failures into a message for the form. */
export async function attempt<T>(fn: () => Promise<{ message?: string; data?: T } | void>): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    return { ok: true, ...(r ?? {}) };
  } catch (err) {
    if (err instanceof FieldError) return { ok: false, error: err.message, field: err.field };
    if (err instanceof UserError || err instanceof AuthError) return { ok: false, error: err.message };
    // redirect()/notFound() throw special errors that must propagate.
    if (err && typeof err === "object" && "digest" in err) throw err;
    console.error(err);
    await reportError(err, { area: "Action" });
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}
