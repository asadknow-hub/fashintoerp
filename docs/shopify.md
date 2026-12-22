# Shopify (fashinto.ae): set-up and safe testing

Phase one connects the ERP to the online store in two directions:

- **Shopify → ERP**: each *new* store order becomes an ERP order (status New),
  and later changes to it are followed (see "Who owns what").
- **ERP → Shopify**: the stock of every mapped size and color, and the fact
  that an order went out (marked fulfilled, with the company and FO number as
  tracking; the customer is **not** emailed by Shopify).

Left out on purpose: bringing in old orders, refunds, cancellations (a
cancellation in Shopify only leaves a notice), and keeping products and prices
the same afterwards (a new product can be created in Shopify, see below).

Everything is on the **Settings → Shopify** page (Owners only), but for
**Create in Shopify**, which is on a product's own page. Each part is switched
on by itself. Stock and fulfillments are sent only after an Owner has approved
the mappings and the dry-run results. Two things are sent only when an Owner
presses their button: **Send past orders**, and **Create in Shopify** (one
draft product).

## 1. In Shopify: make the app (once)

Done by the store owner, in a browser. **Never paste a key or secret into a
chat, an email or a ticket**: they go only into Vercel (step 2).

1. Open Shopify's **Dev Dashboard** (dev.shopify.com, signed in with the
   store owner's account; the Shopify admin's *Settings → Apps* also links
   to it). The app must belong to the same organization as the store.
2. **Create app** → *Start from Dev Dashboard*, name it e.g. "Fashinto ERP".
3. **Versions → Create version**. Under *Access → Scopes*, add:

   | Scope | Why |
   | --- | --- |
   | `read_orders` | read new orders and their changes (Shopify shows the last 60 days) |
   | `read_products` | read products and variants, to map them |
   | `read_locations` | choose the location that is the ERP's stock |
   | `read_inventory`, `write_inventory` | read, then set, the stock at that location |
   | `read_merchant_managed_fulfillment_orders`, `write_merchant_managed_fulfillment_orders` | mark orders as sent, with tracking |
   | `write_orders` | only for "Send past orders" below (add it when you use that page) |
   | `write_products`, `write_files` | only for **Create in Shopify** on a product (the product, and its photos) |

   Leave the *App URL* as it is (the app has no screen in Shopify) and
   **Release** the version.
4. **Protected customer data**: in the app's *Settings → Access requests →
   Protected customer data access*, ask for access to customer data and to
   the fields **Name, Email, Phone and Address** (needed to make the ERP
   order). For an app of your own store it is given at once.
5. **Install** the app on fashinto.ae's store (the *Install app* button on
   the app's page in the Dev Dashboard).
6. In the app's **Settings**, the *Client ID* and *Client secret* are shown.
   Copy them straight into Vercel (next step), nowhere else.
7. The store's own address: Shopify admin → *Settings → Domains*, the one
   that ends in **.myshopify.com** (not fashinto.ae).

(An older custom app made inside the store admin also works: then set
`SHOPIFY_ADMIN_TOKEN` to its `shpat_…` token and `SHOPIFY_CLIENT_SECRET` to
its *API secret key*.)

## 2. In Vercel: the settings (server only)

Vercel → the project → *Settings → Environment Variables*, for **Production**:

| Name | Value |
| --- | --- |
| `SHOPIFY_SHOP_DOMAIN` | e.g. `fashinto.myshopify.com` |
| `SHOPIFY_CLIENT_ID` | the app's Client ID |
| `SHOPIFY_CLIENT_SECRET` | the app's Client secret (also checks every webhook) |
| `SHOPIFY_STORE_WRITES` | leave **unset** for now; `on` only at step 3.8 |
| `CRON_SECRET` | optional: any long random text, for an outside timer (below) |

Then publish again (Deployments → Redeploy) so the app reads them. They are
only ever read on the server: never sent to a browser, shown on a page, kept
in the database, or written to a log. The Shopify page only says whether
each one is there.

## 3. Testing safely, in this order

Each step reads the store only, unless it says otherwise.

1. **Test the connection.** Shows the store, the permissions the app has
   (any missing one is red), its locations, and whether customer details can
   be read. Fix anything red in the Dev Dashboard, then test again.
2. **Location.** Choose the one whose stock is the ERP's stock and that
   orders are sent from.
3. **Products → Load from Shopify.** Every store variant is matched to an ERP
   size and color by its SKU, as a *suggestion*. A SKU shared by two
   variants, a variant without a SKU, or one with no ERP match is flagged,
   never guessed. Approve the suggestions, map the others by typing the ERP
   SKU, or ignore them (gift cards, say). Nothing is used until approved.
4. **Preview.** Reads the store's recent orders and shows what each would
   become: customer, area, items as ERP sizes and colors, COD or paid, and
   why one would be held (an unmapped item, an address that can't be read,
   one that looks like an order already typed by hand). **Nothing is
   imported.** Repeat until the orders you expect are "ready".
   The area: Shopify's "City" box is the ERP's area. When a customer types
   the emirate there instead ("Dubai"), the area is looked for in the street
   lines, among the ERP's own areas for that emirate. When none is named the
   order still comes in, without an area, and is listed on this page for
   someone to set it on the order (it is not held for this).
5. **Register webhooks** (this only tells Shopify where to send order
   news; it changes no order, product or stock).
6. **Order import → Switch on.** From that moment on, new store orders become
   ERP orders, with their pieces taken off the ERP's stock as with any order.
   Older orders are never brought in. Place a test order in the store (or
   wait for a real one) and check it under Orders.
7. **Stock and fulfillments → Dry run.** The system works out exactly what it
   *would* send (shown under *Latest results*) and sends nothing. Use
   "Work out all stock now" and ship an imported order as usual, then compare
   the results with the store.
8. When the dry-run results are right: set `SHOPIFY_STORE_WRITES` to `on` in
   Vercel and redeploy, press **Approve mappings and results**, then switch
   stock and/or fulfillments to **Live**. (Stock can only go live once the
   order import is on: the ERP's stock only counts store sales once their
   orders are imported.)

Changing a mapping on that page, or the location, takes the approval back and
puts live sending back to a dry run, until an Owner approves again. (A product
made with **Create in Shopify** does not, nor do sizes that are gone from the
store or removed from the ERP: they are only unlinked.) To stop
everything at once, remove `SHOPIFY_STORE_WRITES` (or switch the modes off).

## Sending past orders to Shopify (for an app such as Zoko)

Some apps ask the store for an order history. **Settings → Shopify → Send past
orders → Choose orders to send** creates real, **delivered** ERP orders in the
store as finished sales (dated as they were taken, paid, fulfilled).

- Needs one more app permission: **`write_orders`** (Dev Dashboard → the app →
  a new version with that scope → release, then approve the update on the
  store). Then press **Test the connection** again on the Shopify page.
  Also needs `SHOPIFY_STORE_WRITES=on`.
- **Only an Owner / System Admin.** Only delivered orders inside the UAE whose
  items are all linked to Shopify products. Orders with returned pieces, or
  that came from Shopify, are never offered. The list says why for each.
- **Safe:** customers get no email (no confirmation, no shipping notice), the
  store's stock is not changed by the order (and each order's pieces are put
  in line so the store's stock is set to the ERP's anyway), each ERP order is
  sent once, and every sent order is tagged `erp-sent` and `erp-FO…` in Shopify,
  so it is never imported back as a new order.
- **Trial first:** up to 3 orders. Open them in Shopify (customer, address,
  items, amounts, no email, stock unchanged) and press **The trial orders look
  right**. After that, up to 100 at a time. The store takes only a few new
  orders a minute on a trial plan, so they go 5 at a time (**Send the next
  ones**, or automatically in the background).
- A fault on the way (answer lost) is not repeated blindly: the next try first
  looks for the tag in Shopify and takes the order if it is already there.
- These orders will appear in the store's sales reports and customer list.

## Creating a new product in Shopify

A product made in the ERP that the store does not have yet: open it in the ERP
and press **Create in Shopify** (Owner / System Admin only).

- First a pop-up shows what will be made: name, price, sizes, colors with
  their photo, pieces, category, brand, the description (**customers read it
  in the store**), and every SKU with its price (**the same as in the ERP**).
  Nothing is sent until **Create the draft** is pressed, and nothing at all if
  the product was changed since it was shown.
- **It is made as a draft**: no customer sees it. Press **Open in Shopify** on
  the product's page, look it over, set it to *Active* there and tick
  *Online Store* under *Publishing*. (*Active* alone does not put it on the
  website.)
- **A photo for each color:** on the photo (product page or Add product),
  choose **Which color?**. The main photo comes first. Videos are
  not sent, nor photos that are not JPG, PNG, WebP or GIF. Shopify fetches the photos in the next minute; if it can't use
  one, a note says so on the product's page.
- **Linked at once:** each size and color is linked to the one made from it, so
  its stock follows the ERP (when sending stock is live) and its orders come in
  right. The approval of the other mappings is not taken back.
- **Never twice:** if the store already has a product with one of these SKUs,
  nothing is made and that product is named. One with the same name but other
  SKUs is pointed out first (if it was added there since the list was last
  loaded, nothing is made either: **Load from Shopify** first). If Shopify's answer is lost, the product is looked
  for there (by its tag `erp-product-…`) and linked as it is.
- **To start over:** delete the draft in Shopify, press **Load from Shopify** on
  Settings → Shopify (it is unlinked then; the other products are not
  touched), and create it again.
- Not sent: the prices for 2, 3 or 4 pieces, and the cost. Later changes to the
  name, price, SKUs or photos are not sent either: change them in both places.
  Sizes and colors added later are to be added in Shopify too, then loaded and
  approved on Settings → Shopify. (Approving a mapping puts live sending back to
  a dry run until an Owner approves it again.)
- Needs the permissions **`write_products`** and **`write_files`** (a new
  version of the app, approved on the store), then **Test the connection**.
  Also needs `SHOPIFY_STORE_WRITES=on`.

A product prepared with its photos in `scripts/prepared` is added to the ERP by
the update that brings it (`scripts/add-prepared.ts`), once, without pieces or
cost. It reaches the store like any other: with the button.

## Products whose customers choose a print

A plain piece that is printed after the order comes in (a hoodie, say): the
customer picks the print on the product's page, and every order says it.

In the ERP, on the product's page, under **Prints** (Owner / System Admin):

- **Customers choose: Yes / No.** Stock stays one number for each size and
  color (the plain pieces). An order of it has to say its print before it can
  be packed.
- **Change the prints**: one list for all such products. Add one (a PNG with
  a see-through background), switch one off, or move one up. The first one is
  the one the shop's page opens with.
- **The shop's page**: the code to paste into Shopify, with the steps.
- **Send to the shop**: gives the store the prints as they are now. Nothing of
  the list reaches the store until it is pressed (a product just made with
  **Create in Shopify** gets them at once). The box says when the store is behind.

In Shopify, **once, before the first Send to the shop** (and again after
publishing another theme): Online Store → Edit theme → Products → Create
template, named **print**, based on *Default product*. Hide *Product
information*, add a section *Custom Liquid*, paste the code, move it to the
top, save. While the template is not there, such a product shows on the usual
product page, where nobody can choose a print. Read the product's description
too: it shows on the page, and must not say that there are no prints.

- The print comes with the item of the order, as its property **Print**. One
  the ERP does not know, or none (bought through a quick-add button, say), does
  not hold the order: it comes in, a notice is left, and the order says that
  its print is still to be chosen. What the customer had picked is in the
  order's note.
- **No print** can be chosen with *Edit items* on an order that holds a piece
  without one (sold plain, before customers could choose).
- Prices, photos, sizes and what is sold out come from the product in the
  store, so the code is not changed when they change. The photo of each color
  should be 4:5 (1600 × 2000), with the piece where it is on the first ones:
  the print is laid over it.
- What the store is given: the field `fashinto.prints` on the product (the
  prints with their pictures, and how each of the store's colors looks), the
  pictures in its files, and the product's template. Never a price or a stock
  number. If the product had another template, the answer and the activity log
  say which. A picture that was deleted from the store's files is given again.
- Other products are brought up to date along with this one, but only those
  whose prints were sent before.

## Who owns what

| Field | Owner | How it flows |
| --- | --- | --- |
| That the order exists; customer, phone, address; items, prices, discounts; payment (COD = what is still to pay) | Shopify | copied in at import. Later address, phone or payment changes are copied only while the ERP order is still New and not handed to a courier or rider; otherwise, and for changed items or a cancellation, a notice is left on the Shopify page |
| Shopify's own statuses (paid, fulfilled, cancelled) | Shopify | kept on the link, shown only |
| The work on an order (confirmed, packed, shipped…), the company or rider | ERP | sent as a fulfillment with tracking once it went out |
| Stock of each size and color | ERP | sent to the chosen location ("available"); never read back |

Nothing flows back the way it came, so an update can't bounce between the two.

## How it stays safe

- **Webhooks** are checked against the app's secret over the body exactly as
  received (HMAC-SHA256), and must come from this store. Each is kept once by
  its `X-Shopify-Webhook-Id` (Shopify's retries are dropped) and answered at
  once; the order itself is then read from Shopify as it is now, so late or
  out-of-order deliveries do no harm. Only the order's id and version are
  kept, no customer details.
- **Duplicates**: one store order is only ever made once (a database lock on
  its Shopify id, and a unique link).
- **Retries**: "too many requests" from Shopify is waited out as long as
  Shopify says; faults on the way are tried again with growing pauses. What
  still fails is listed on the page with the reason and a **Retry** button.
- **Stock** is set only from the number the store had a moment before
  (Shopify refuses if it changed meanwhile, and it is read and tried again),
  with an idempotency key so a repeated request is applied once.
- **Missed updates**: every few minutes while the system is open, it asks
  Shopify for orders changed since the last look, tries held orders again,
  and puts in line any stock or fulfillment that was not sent.
- **Without anyone using the system** (nights): an outside timer can call
  `GET /api/shopify/sync` with the header `Authorization: Bearer <CRON_SECRET>`
  (for example a Vercel Cron Job, which sends it by itself).

## Where the code is

- `src/lib/shopify/`: `config` (settings), `client` (API, token, retries),
  `verify` (webhook signature), `mapping`, `orders` (preview, import,
  updates), `push` (stock and fulfillments), `sync` (webhook inbox, look for
  missed changes), `products` (a new product), `prints` (the prints of a
  product, and its page).
- `public/shop/print-page.liquid`: the code of the page where a print is chosen.
- `src/app/api/shopify/webhooks`, `src/app/api/shopify/sync`.
- `src/app/(app)/settings/shopify/`: the page and its buttons.
- Tables `shopify_state`, `shopify_variant_links`, `shopify_order_links`,
  `shopify_events` (webhook inbox), `shopify_jobs` (updates for the store);
  database triggers put a job in line when stock changes or an order goes out.
- `tests/e2e-shopify.js` runs all of it against a stand-in store.

Shopify's documentation used: the GraphQL Admin API (version 2026-10),
authentication with the client credentials grant, webhooks (HTTPS delivery
and HMAC verification), protected customer data, `inventorySetQuantities`,
`fulfillmentCreate` and `fulfillmentTrackingInfoUpdate`, and API rate limits.
