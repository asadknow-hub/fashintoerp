// The kinds of account, from the top down:
//   admin – the System Admin: the one top account, set up first.
//   owner – an Owner: a partner. Runs the business like the System Admin
//           does, but can't touch the System Admin's or another Owner's account.
//   staff – Staff: takes and moves orders.
//   rider – a private delivery rider. Works outside the office: sees only
//           the orders given to them, on a screen of their own (/rider),
//           and nothing else of the system.
export const roles = ["admin", "owner", "staff", "rider"] as const;
export type Role = (typeof roles)[number];
// The people of the office: everyone but a rider. Every page and action of
// the system itself is for them only (see getUser in src/lib/auth.ts).
export type OfficeRole = Exclude<Role, "rider">;

export const roleLabel = { admin: "System Admin", owner: "Owner", staff: "Staff", rider: "Rider" } as const;

// Owners and the System Admin run the business: settings, staff, the
// activity log, editing and deleting orders.
export const manages = (role: Role) => role === "admin" || role === "owner";

// Whose account someone may edit or delete: only the ones below them.
export const canManage = (me: Role, them: Role) =>
  me === "admin" ? them !== "admin" : me === "owner" && (them === "staff" || them === "rider");

// The roles someone may give to an account they add or edit.
export const givable = (me: Role): Role[] =>
  me === "admin" ? ["staff", "rider", "owner"] : me === "owner" ? ["staff", "rider"] : [];
