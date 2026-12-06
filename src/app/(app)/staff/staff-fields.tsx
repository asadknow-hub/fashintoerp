"use client";

import { CalendarDays } from "lucide-react";
import { useState } from "react";
import { DUTIES } from "@/lib/duties";
import { givable, type Role, roleLabel, roleName, SUPPORT, SUPPORT_LABEL } from "@/lib/roles";
import { type Employment, employmentLabel, payDayLabel } from "@/lib/salary";

export type StaffJob = {
  salary: number | null;
  startDate: string | null;
  payDay: number | null;
  employment: Employment;
  duties: string[];
  // A rider: what they are paid for each delivery (nothing when on a salary).
  riderFee?: number | null;
};

const employmentDot: Record<Employment, string> = {
  active: "bg-emerald-500",
  on_leave: "bg-amber-500",
  left: "bg-stone-400",
};

function Label({ children, required }: { children: React.ReactNode; required?: boolean }) {
  return (
    <span className="mb-1 block text-xs font-semibold text-stone-800">
      {children}
      {required && <span className="text-rose-600"> *</span>}
    </span>
  );
}
const hint = "mt-1 block text-[11px] text-stone-500";

// The fields shared by the "add" and "edit" staff forms: who they are, how
// they sign in, and their job (salary, start date, the monthly pay date).
export function StaffFields({
  staff,
  self = false,
  mine,
  currency,
}: {
  staff?: { name: string; email: string; role: Role; support?: boolean; active: boolean } & StaffJob;
  self?: boolean;
  // The role of whoever is filling this in: it decides which roles they can give.
  mine: Role;
  currency: string;
}) {
  const editing = !!staff;
  const choices = givable(mine);
  const [employment, setEmployment] = useState<Employment>(staff?.employment ?? "active");
  // What is chosen under Role: a role, or "Customer Support" (which is
  // Staff by another name: see roleName).
  type Choice = Role | typeof SUPPORT;
  const [role, setRole] = useState<Choice>(
    staff?.role === "staff" && staff.support ? SUPPORT : (staff?.role ?? "staff"),
  );
  const support = role === SUPPORT;
  const rider = role === "rider";
  const logistics = role === "logistics";
  return (
    <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
      <label className="block">
        <Label required>Name</Label>
        <input name="name" required defaultValue={staff?.name} className="input" />
      </label>
      <label className="block">
        <Label required>Email</Label>
        <input name="email" type="email" required defaultValue={staff?.email} className="input" />
        {!editing && <span className={hint}>They sign in with this.</span>}
      </label>

      <label className="block">
        <Label required>Role</Label>
        {self || choices.length < 2 ? (
          <>
            <input
              type="hidden"
              name="role"
              value={self && staff ? (staff.role === "staff" && staff.support ? SUPPORT : staff.role) : "staff"}
            />
            <input
              value={self && staff ? roleName(staff.role, staff.support) : roleLabel.staff}
              disabled
              className="input bg-stone-100"
            />
          </>
        ) : (
          <select
            name="role"
            value={role}
            onChange={(event) => setRole(event.target.value as Choice)}
            className="input"
          >
            {choices.flatMap((one) => [
              <option key={one} value={one}>
                {roleLabel[one]}
              </option>,
              // Offered right under Staff, whose access it shares.
              ...(one === "staff"
                ? [
                    <option key={SUPPORT} value={SUPPORT}>
                      {SUPPORT_LABEL}
                    </option>,
                  ]
                : []),
            ])}
          </select>
        )}
        <span className={hint} data-role-hint>
          {self
            ? "You can't change your own role."
            : rider
              ? "A private delivery rider: signs in on their phone and sees only the orders given to them, nothing else."
              : logistics
              ? "Gets orders out: sees only the order board, the riders and the delivery status. No products, accounts, customers or reports."
              : support
              ? "The same access as Staff, under this name. They can be put on the Timetable."
              : mine === "admin"
              ? "An Owner is a partner: they manage staff and settings."
              : "Only the System Admin can add an Owner."}
        </span>
      </label>
      {self ? (
        <label className="block">
          <Label>Password</Label>
          <input value="••••••••" disabled className="input bg-stone-100" />
          <span className={hint}>Change your own password in Settings.</span>
        </label>
      ) : (
        <label className="block">
          <Label required={!editing}>{editing ? "New password" : "Password"}</Label>
          <input
            name="password"
            type="text"
            autoComplete="off"
            required={!editing}
            minLength={8}
            className="input"
          />
          <span className={hint}>
            {editing
              ? "Leave empty to keep the current password."
              : "At least 8 characters. Share it with them."}
          </span>
        </label>
      )}

      {editing &&
        (self ? (
          <input type="hidden" name="active" value="on" />
        ) : (
          <div>
            <Label>Can sign in</Label>
            <label className="flex cursor-pointer items-center gap-2.5 py-1 text-sm">
              <input
                type="checkbox"
                name="active"
                defaultChecked={staff.active}
                className="peer sr-only"
              />
              <span className="relative h-6 w-11 shrink-0 rounded-full bg-stone-300 transition peer-checked:bg-brand peer-focus-visible:ring-2 peer-focus-visible:ring-brand-300 after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow after:transition peer-checked:after:translate-x-5" />
              Can sign in
            </label>
            <span className={hint}>Allow this staff member to access the system.</span>
          </div>
        ))}
      <label className="block">
        <Label>Employment status</Label>
        <span className="relative block">
          <span
            className={
              "pointer-events-none absolute top-1/2 left-3 size-2 -translate-y-1/2 rounded-full " +
              employmentDot[employment]
            }
          />
          <select
            name="employment"
            value={employment}
            onChange={(event) => setEmployment(event.target.value as Employment)}
            className="input pl-7"
          >
            {(Object.keys(employmentLabel) as Employment[]).map((key) => (
              <option key={key} value={key}>
                {employmentLabel[key]}
              </option>
            ))}
          </select>
        </span>
      </label>

      <label className="block">
        <Label>Salary</Label>
        <span className="flex overflow-hidden rounded-lg border border-stone-200 bg-white focus-within:border-brand focus-within:ring-1 focus-within:ring-brand">
          <span className="flex items-center bg-stone-100 px-2.5 text-sm font-medium text-stone-600">
            {currency}
          </span>
          <input
            name="salary"
            inputMode="decimal"
            defaultValue={staff?.salary ?? ""}
            placeholder="0"
            aria-label="Salary"
            className="min-w-0 flex-1 px-2.5 py-1.5 text-sm tabular-nums outline-none"
          />
        </span>
        <span className={hint}>What they are paid a month. Leave empty if none.</span>
      </label>
      <label className="block">
        <Label>Start date</Label>
        <input
          name="startDate"
          type="date"
          defaultValue={staff?.startDate ?? ""}
          className="input"
        />
      </label>

      <label className="block">
        <Label>Monthly pay date</Label>
        <span className="relative block">
          <CalendarDays className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-stone-500" />
          <select name="payDay" defaultValue={staff?.payDay ?? ""} className="input pl-8">
            <option value="">Not set</option>
            {Array.from({ length: 31 }, (_, index) => index + 1).map((day) => (
              <option key={day} value={day}>
                {payDayLabel(day)}
              </option>
            ))}
          </select>
        </span>
      </label>

      {rider && (
        <label className="block" data-rider-fee>
          <Label>Paid per delivery</Label>
          <span className="flex overflow-hidden rounded-lg border border-stone-200 bg-white focus-within:border-brand focus-within:ring-1 focus-within:ring-brand">
            <span className="flex items-center bg-stone-100 px-2.5 text-sm font-medium text-stone-600">
              {currency}
            </span>
            <input
              name="riderFee"
              inputMode="decimal"
              defaultValue={staff?.riderFee ?? ""}
              placeholder="0"
              aria-label="Paid per delivery"
              className="min-w-0 flex-1 px-2.5 py-1.5 text-sm tabular-nums outline-none"
            />
          </span>
          <span className={hint}>
            What each delivery costs you with this rider. Leave empty if they are only on a
            salary.
          </span>
        </label>
      )}

      <fieldset className={"sm:col-span-2" + (rider || logistics ? " hidden" : "")} data-duties>
        <legend className="mb-1 block text-xs font-semibold text-stone-800">Duties</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DUTIES.map((duty) => (
            <label
              key={duty.key}
              className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-sm has-checked:border-brand-300 has-checked:bg-brand-50"
            >
              <input
                type="checkbox"
                name="duties"
                value={duty.key}
                defaultChecked={staff?.duties.includes(duty.key) ?? false}
                className="size-4 shrink-0 cursor-pointer accent-[#5b4fd9]"
              />
              {duty.label}
            </label>
          ))}
        </div>
        <span className={hint}>
          What this person is responsible for. They see the ticked ones on their dashboard, under
          &quot;Duties assigned to me&quot;.
        </span>
      </fieldset>
    </div>
  );
}
