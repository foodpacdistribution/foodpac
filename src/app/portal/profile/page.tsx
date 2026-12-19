import { translatedTitle } from "@/lib/i18n/server";
import { initials } from "@/lib/account";
import { NameForm, PasswordForm, ProfileCard } from "@/components/profile-forms";
import { getCurrentCustomer, isStaffShop } from "@/lib/auth/dal";
import { aud, PAYMENT_TERMS_LABEL } from "@/lib/money";
import { BusinessForm } from "./business-form";
import { getDb } from "@/lib/db";
import { smsEnabled } from "@/lib/sms";
import { ownTexts } from "@/lib/sms-campaigns";
import { RestockToggle } from "./restock-toggle";
import { TextsForm } from "./texts-form";
import { T } from "@/components/i18n";

export const generateMetadata = translatedTitle("Profile");

export default async function ProfilePage() {
  const viewer = await getCurrentCustomer();
  if (!viewer) return null;
  const { user, customer: c } = viewer;
  if (user.mustChangePassword)
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <div className="rounded-3xl border border-amber-300 bg-amber-50 p-5 sm:p-6">
          <h1 className="font-display text-xl font-semibold tracking-tight text-amber-950"><T>{"Welcome! First, choose your own password"}</T></h1>
          <p className="mt-1.5 text-sm text-amber-900/80">
            <T>{"You signed in with the starting password we gave you. Choose a new one only you know, then you can shop and order."}</T>
          </p>
        </div>
        <ProfileCard title={<T>{"Password"}</T>} description={<T>{"Current password: the starting password we gave you."}</T>}>
          <PasswordForm />
        </ProfileCard>
      </div>
    );
  // An admin's own shop account: their login is under Profile & password in the back office.
  const staff = isStaffShop(c, user);
  // Office staff in a customer's account: the login and what the customer agreed to are the customer's own.
  const acting = !!user.actingFor;
  const texts = await ownTexts(await getDb(), c);
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-4">
        <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-leaf-700 font-display text-xl font-semibold text-white">{initials(staff ? user.name : c.name)}</span>
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight">{c.name}</h1>
          <p className="text-sm text-leaf-900/60">
            {!staff && <><T>{"Customer code"}</T> <span className="font-mono font-semibold text-leaf-950">{c.code}</span> · </>}{c.approved ? <T>{"Approved trade account"}</T> : <T>{"Waiting for approval"}</T>} · <T>{PAYMENT_TERMS_LABEL[c.paymentTerms]}</T>
            {c.creditLimitCents !== null && <> · <T vars={{ amount: aud(c.creditLimitCents) }}>{"credit limit {amount}"}</T></>}
          </p>
        </div>
      </div>
      <ProfileCard title={<T>{"Business details"}</T>} description={<T>{"Shown on your invoices and used for deliveries."}</T>}>
        <BusinessForm name={c.name} phone={c.phone} email={c.email} address={c.address} abn={c.abn} />
      </ProfileCard>
      {!acting && <ProfileCard title={<T>{"Emails"}</T>}>
        <RestockToggle on={c.restockEmails} />
      </ProfileCard>}
      {/* Shown while texts are on, or to anyone who agreed, so they can always stop. */}
      {!acting && (smsEnabled() || texts.on) && (
        <ProfileCard title={<T>{"Text messages"}</T>}>
          <TextsForm on={texts.on} mobile={texts.mobile} />
        </ProfileCard>
      )}
      {!staff && !acting && <><ProfileCard title={<T>{"Your login"}</T>} description={<T>{"The person signed in on this account. Sign in with this email or your customer code."}</T>}>
        <NameForm name={user.name} email={user.email} />
      </ProfileCard>
      <ProfileCard title={<T>{"Password"}</T>}>
        <PasswordForm />
      </ProfileCard></>}
    </div>
  );
}
