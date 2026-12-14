// The kinds of account, from the top down:
//   admin – the System Admin: the one top account, set up first.
//   owner – an Owner: a partner. Runs the business like the System Admin
//           does, but can't touch the System Admin's or another Owner's account.
//   staff – Staff: takes and moves orders.
//   logistics – the Logistics Manager: gets orders out of the door. Sees the
//           order board, the riders and the delivery status, and nothing
//           else: no prices of the business, products, accounts, customers.
//   rider – a private delivery rider. Works outside the office: sees only
//           the orders given to them, on a screen of their own (/rider),
//           and nothing else of the system.
export const roles = ["admin", "owner", "staff", "logistics", "rider"] as const;
export type Role = (typeof roles)[number];
// The people of the office. Every page and action of the system is for them
// only (see getUser in src/lib/auth.ts), unless it asks for more by name.
export type OfficeRole = "admin" | "owner" | "staff";
// The office and the Logistics Manager: who may use the order board, the
// riders and the delivery status (see getDesk).
export type DeskRole = OfficeRole | "logistics";

export const roleLabel = {
  admin: "System Admin",
  owner: "Owner",
  staff: "Staff",
  logistics: "Logistics Manager",
  rider: "Rider",
} as const;

// "Customer Support" is Staff by another name: an account of the role
// "staff" that is marked `support`. Nothing it may see or do differs from
// Staff (no check anywhere looks at the mark); it is what they are called,
// and who can be put on the Timetable. On the staff form it is offered next
// to the roles, as this choice.
export const SUPPORT = "support";
export const SUPPORT_LABEL = "Customer Support";
// What someone is called: their role, or "Customer Support".
export const roleName = (role: Role, support?: boolean | null) =>
  role === "staff" && support ? SUPPORT_LABEL : roleLabel[role];

// Where someone lands after signing in, and where they are sent back to
// from a page that is not theirs.
export const homeOf = (role: Role) =>
  role === "rider" ? "/rider" : role === "logistics" ? "/orders?view=board" : "/";

// Owners and the System Admin run the business: settings, staff, the
// activity log, editing and deleting orders.
export const manages = (role: Role) => role === "admin" || role === "owner";

// Who uploads a delivery company's file and brings the orders up to date
// with it: Owners, the System Admin and the Logistics Manager.
export const updatesFromFile = (role: Role) => manages(role) || role === "logistics";

// Whose account someone may edit or delete: only the ones below them.
export const canManage = (me: Role, them: Role) =>
  me === "admin" ? them !== "admin" : me === "owner" && (them === "staff" || them === "logistics" || them === "rider");

// The roles someone may give to an account they add or edit.
export const givable = (me: Role): Role[] =>
  me === "admin"
    ? ["staff", "logistics", "rider", "owner"]
    : me === "owner"
      ? ["staff", "logistics", "rider"]
      : [];
