import { and, asc, count, desc, eq, exists, ilike, inArray, isNotNull, or, type SQL, sql } from "drizzle-orm";
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, Gift, List, Star, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { redirect } from "next/navigation";
import { ClickableRow } from "@/components/clickable-row";
import { CopyButton } from "@/components/copy-button";
import {
  Empty,
  ExchangeInfo,
  OrderBadge,
  pageNumber,
  Pager,
} from "@/components/ui";
import { db } from "@/db";
import {
  customers,
  deliveryCompanies,
  orderItems,
  orders,
  ownAwbPrints,
  productMedia,
  products,
  shopifyOrderLinks,
  users,
  variants,
} from "@/db/schema";
import { requireDesk } from "@/lib/auth";
import { boardPulse } from "@/lib/pulse";
import {
  formatDate,
  formatDateTime,
  formatMoney,
  isUuid,
  likeTerm,
  orderName,
  starWords,
  orderOfOwnAwb,
  ownAwbNumber,
  phoneTerms,
  pieceWords,
  sortSizes,
  variantLabel,
} from "@/lib/format";
import { giftWords } from "@/lib/gift";
import { cityCode } from "@/lib/locations";
import { dayLabel, realDay } from "@/lib/salary";
import { paidToOffice } from "@/lib/rider-short";
import { getPrefs } from "@/lib/settings";
import { waitingForStock } from "@/lib/shelf";
import { kindLabel, statusLabel, ticketName } from "@/lib/ticket-words";
import { activeTickets } from "@/lib/tickets";
import { updatesFromFile } from "@/lib/roles";
import { UploadStatus } from "../delivery-status/upload-status";
import { RememberList } from "./list-place";
import { OrderActions, type OrderCard } from "./order-actions";
import { BoardCities } from "./board-cities";
import { BoardFilter } from "./board-filter";
import { BoardMap } from "./board-map";
import { OrderBoard } from "./order-board";
import { EditInstruction } from "./instruction-edit";
import { FindDuplicates } from "./find-duplicates";
import { ItemCount } from "./item-count";
import { ProductFilter } from "./product-filter";
import { CreateAwb } from "./create-awb";
import { ScanPack } from "./scan-pack";
import { AwbWaiting, ExportAwb } from "./export-awb";
import { CustomPeriod } from "./order-period";
import { OrderLookup } from "./order-lookup";
import { cancelledInShopify } from "@/lib/shopify-cancelled";
import { OrderSearch } from "./order-search";
import { Fresh } from "@/components/fresh";
import { Live } from "@/components/live";
import { builtAt, heldPage } from "@/lib/page-life";

type Status = (typeof orders.status.enumValues)[number];

const PAGE_SIZE = 50;
const BOARD_SIZE = 400;

const filters: { key: string; label: string; statuses?: Status[] }[] = [
  { key: "", label: "All" },
  {
    key: "open",
    label: "To send out",
    statuses: ["new", "confirmed", "packed"],
  },
  // Taken for pieces that are not in stock, and not sent out yet.
  { key: "nostock", label: "Waiting for stock" },
  { key: "shipped", label: "Dispatched", statuses: ["shipped"] },
  { key: "delivered", label: "Delivered", statuses: ["delivered"] },
  { key: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
  { key: "returned", label: "Returns", statuses: ["returned"] },
];

// The columns the list can be sorted by, with what each sorts on and the
// direction the first click gives: newest and biggest first, names from A.
type Direction = "asc" | "desc";
const sorts = {
  date: { first: "desc", by: sql`${orders.createdAt}` },
  // FO9 before FO10: by the number in it, not letter by letter.
  order: {
    first: "desc",
    by: sql`coalesce(nullif(regexp_replace(coalesce(${orders.trackingNumber}, ''), '[^0-9]', '', 'g'), '')::numeric, ${orders.number})`,
  },
  customer: { first: "asc", by: sql`lower(${customers.name})` },
  items: {
    first: "desc",
    by: sql`(select coalesce(sum(i.quantity), 0) from order_items i where i.order_id = ${orders.id})`,
  },
  instruction: { first: "asc", by: sql`lower(nullif(trim(${orders.instruction}), ''))` },
  description: {
    first: "asc",
    by: sql`(
      select string_agg(lower(p.name) || ' ' || coalesce(v.size, '') || ' ' || coalesce(v.color, ''), ', ' order by p.name, v.created_at)
      from order_items i
      join variants v on v.id = i.variant_id
      join products p on p.id = v.product_id
      where i.order_id = ${orders.id}
    )`,
  },
  // By city, then by area inside it.
  address: {
    first: "asc",
    by: sql`lower(nullif(trim(concat_ws(' ', ${orders.city}, ${orders.area}, ${orders.street})), ''))`,
  },
  cod: {
    first: "desc",
    by: sql`case when ${orders.payment} = 'cod' or ${orders.exchangeOfId} is not null then ${orders.codAmount} else 0 end`,
  },
  // How far along the order is.
  actions: {
    first: "asc",
    by: sql`case ${orders.status} when 'new' then 0 when 'confirmed' then 1 when 'packed' then 1 when 'shipped' then 2 when 'delivered' then 3 when 'returned' then 4 else 5 end`,
  },
} satisfies Record<string, { first: Direction; by: SQL }>;
type SortKey = keyof typeof sorts;

export default async function OrdersPage({
  searchParams,
}: PageProps<"/orders">) {
  "use cache: private";
  heldPage();
  const user = await requireDesk();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 80) : "";
  // The Logistics Manager has the board, and only the board.
  const logistics = user.role === "logistics";
  // From My Actions: only the orders the store cancelled that are still open here.
  const shopifyCancelled = params.shopify === "cancelled";
  // On the board: only the orders with one delivery company or rider.
  const withTyped = typeof params.with === "string" ? params.with : "";
  const carrier =
    params.view === "board" && (withTyped === "riders" || (/^[cr]:/.test(withTyped) && isUuid(withTyped.slice(2))))
      ? withTyped
      : "";
  // On the board: only the orders of the cities ticked ("" is "no city").
  const cityTyped = params.view === "board" && typeof params.city === "string" ? params.city : "";
  const boardCities = cityTyped
    ? [...new Set(cityTyped.split("|").map((name) => name.trim().slice(0, 80)))].slice(0, 40)
    : [];
  if (logistics && (params.view !== "board" || params.product || params.status)) {
    redirect(
      "/orders?" +
        new URLSearchParams({
          view: "board",
          ...(q && { q }),
          ...(carrier && { with: carrier }),
          ...(boardCities.length > 0 && { city: boardCities.join("|") }),
          ...(shopifyCancelled && { shopify: "cancelled" }),
        }),
    );
  }
  const status = typeof params.status === "string" ? params.status : "";
  const filter = filters.find((f) => f.key === status) ?? filters[0];
  // The same orders as cards in columns, one column per step.
  const board = params.view === "board";
  const { currency, timezone } = await getPrefs();
  // A plain number is an order's own; so is the one inside the number of
  // our own airway bill ("FL00001253"), typed or scanned from the label.
  const number = /^#?\d+$/.test(q) ? Number(q.replace("#", "")) : orderOfOwnAwb(q);

  // Opened from a product page: only the orders that contain that product.
  const productId =
    typeof params.product === "string" && isUuid(params.product) ? params.product : null;
  const [only] = productId
    ? await db.select({ name: products.name }).from(products).where(eq(products.id, productId))
    : [];
  // The products the list can be narrowed to: those on sale, and the one
  // picked now even if it was taken off sale since.
  const pickable = board
    ? []
    : await db
        .select({ id: products.id, name: products.name })
        .from(products)
        .where(productId ? or(eq(products.archived, false), eq(products.id, productId)) : eq(products.archived, false))
        .orderBy(asc(products.name));

  const page = pageNumber(params.page);
  const sort: SortKey =
    typeof params.sort === "string" && Object.hasOwn(sorts, params.sort)
      ? (params.sort as SortKey)
      : "order";
  const dir: Direction =
    params.dir === "asc" || params.dir === "desc" ? params.dir : sorts[sort].first;
  // When the orders were taken: today, the last 7 days, days of one's own
  // choosing, or (said by nothing) all time. By the business's calendar.
  const day = (key: string) =>
    typeof params[key] === "string" && realDay(params[key] as string) ? (params[key] as string) : "";
  const from = day("from");
  const to = day("to");
  const period =
    from || to
      ? "custom"
      : params.when === "today" || params.when === "yesterday" || params.when === "7"
        ? params.when
        : "";
  const takenOn = sql`(${orders.createdAt} at time zone ${timezone})::date`;
  const todayIs = sql`(now() at time zone ${timezone})::date`;
  const inTime = board
    ? undefined
    : period === "today"
      ? sql`${takenOn} = ${todayIs}`
      : period === "yesterday"
        ? sql`${takenOn} = ${todayIs} - 1`
      : period === "7"
        ? sql`${takenOn} > ${todayIs} - 7`
        : period === "custom"
          ? and(
              from ? sql`${takenOn} >= ${from}::date` : undefined,
              to ? sql`${takenOn} <= ${to}::date` : undefined,
            )
          : undefined;
  // Orders taken for pieces that are not in stock, still to be sent out.
  const waitingNow = board ? null : await waitingForStock();
  // Everything that narrows the list except the filter itself, so that
  // each filter can say how many orders it would show.
  const rest = and(
    inTime,
    shopifyCancelled ? cancelledInShopify : undefined,
    only
      ? exists(
          db
            .select({ one: sql`1` })
            .from(orderItems)
            .innerJoin(variants, eq(variants.id, orderItems.variantId))
            .where(and(eq(orderItems.orderId, orders.id), eq(variants.productId, productId!))),
        )
      : undefined,
    q
      ? or(
          ilike(customers.name, likeTerm(q)),
          ilike(customers.phone, likeTerm(q)),
          ilike(orders.trackingNumber, likeTerm(q)),
          // The number the Shopify store gave it ("#1002").
          exists(
            db
              .select({ one: sql`1` })
              .from(shopifyOrderLinks)
              .where(and(eq(shopifyOrderLinks.orderId, orders.id), ilike(shopifyOrderLinks.name, likeTerm(q)))),
          ),
          // A number typed with spaces, a leading 0 or the country code.
          ...phoneTerms(q).flatMap((term) => [
            ilike(customers.phone, term),
            ilike(orders.phone2, term),
          ]),
          number !== null && number < 2 ** 31
            ? eq(orders.number, number)
            : undefined,
        )
      : undefined,
  );
  // An order's city as the board's filter names it ("": none written).
  const cityName = sql<string>`coalesce(nullif(btrim(${orders.city}), ''), '')`;
  // The board: everything still on its way, plus what was delivered this week.
  const onBoard = or(
    inArray(orders.status, ["new", "confirmed", "packed", "shipped"]),
    and(
      eq(orders.status, "delivered"),
      sql`coalesce(${orders.deliveredAt}, ${orders.createdAt}) >= now() - interval '7 days'`,
    ),
  );
  const where = and(
    board
      ? onBoard
      : filter.statuses
        ? inArray(orders.status, filter.statuses)
        : filter.key === "nostock"
          ? waitingNow?.size
            ? inArray(orders.id, [...waitingNow.keys()])
            : sql`false`
          : undefined,
    carrier === "riders"
      ? isNotNull(orders.riderId)
      : carrier.startsWith("c:")
        ? eq(orders.deliveryCompanyId, carrier.slice(2))
        : carrier.startsWith("r:")
          ? eq(orders.riderId, carrier.slice(2))
          : undefined,
    boardCities.length > 0 ? inArray(cityName, boardCities) : undefined,
    rest,
  );
  // The cities the board can be narrowed to: the ones that have an order on
  // it now (with the company or rider chosen), the most orders first, and
  // the ones ticked.
  const cityRows = board
    ? await db
        .select({ name: cityName, count: count() })
        .from(orders)
        .where(
          and(
            onBoard,
            carrier === "riders"
              ? isNotNull(orders.riderId)
              : carrier.startsWith("c:")
                ? eq(orders.deliveryCompanyId, carrier.slice(2))
                : carrier.startsWith("r:")
                  ? eq(orders.riderId, carrier.slice(2))
                  : undefined,
          ),
        )
        .groupBy(cityName)
        .orderBy(desc(count()), cityName)
        .limit(200)
    : [];
  const cityChoices = [
    ...cityRows,
    ...boardCities.filter((name) => !cityRows.some((row) => row.name === name)).map((name) => ({ name, count: 0 })),
  ];
  // The riders the board can be narrowed to: the ones who can be given
  // orders, and anyone who still has one on the board.
  const boardStamp = board ? await boardPulse() : "";
  const boardRiders = board
    ? await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(
          and(
            eq(users.role, "rider"),
            or(
              eq(users.active, true),
              sql`exists (select 1 from orders o where o.rider_id = ${users.id} and o.status in ('confirmed', 'packed', 'shipped'))`,
            ),
          ),
        )
        .orderBy(asc(users.name))
    : [];
  const [[{ total }], rows, companies, perStatus, [short]] = await Promise.all([
    db
      .select({ total: count() })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .where(where),
    db
      .select({
        id: orders.id,
        number: orders.number,
        status: orders.status,
        payment: orders.payment,
        codAmount: orders.codAmount,
        total: orders.total,
        refundSentAt: orders.refundSentAt,
        deliveredOn: orders.deliveredAt,
        awbExportedAt: orders.awbExportedAt,
        // Our own airway bill ("Create AWB"): when its label was last made.
        ownAwbAt: orders.ownAwbAt,
        ownAwbByName: orders.ownAwbByName,
        packedAt: orders.packedAt,
        packedByName: orders.packedByName,
        packHoldAt: orders.packHoldAt,
        packHoldByName: orders.packHoldByName,
        giftNote: orders.giftNote,
        giftSize: orders.giftSize,
        starredAt: orders.starredAt,
        starredByName: orders.starredByName,
        ref: orders.trackingNumber,
        // The number the Shopify store gave it, for an order that came from there.
        shopifyName: sql<string | null>`(
          select l.name from shopify_order_links l where l.order_id = ${orders.id} limit 1
        )`,
        // Cancelled by the store, still open here: it waits for someone to cancel it here too.
        shopifyCancelled: cancelledInShopify,
        instruction: orders.instruction,
        deliveryTime: orders.deliveryTime,
        pinLocation: orders.pinLocation,
        pinLat: orders.pinLat,
        pinLon: orders.pinLon,
        // The latest note on the order.
        notes: sql<string | null>`(
          select n.body from order_notes n
          where n.order_id = ${orders.id} order by n.created_at desc limit 1
        )`,
        city: orders.city,
        area: orders.area,
        street: orders.street,
        shippingAddress: orders.shippingAddress,
        phone2: orders.phone2,
        companyId: orders.deliveryCompanyId,
        company: deliveryCompanies.name,
        riderId: orders.riderId,
        outWay: orders.outWay,
        riderName: orders.riderName,
        riderCash: orders.riderCash,
        riderShortDecision: orders.riderShortDecision,
        riderShortAmount: orders.riderShortAmount,
        // What the rider said when they could not deliver it.
        riderNote: sql<string | null>`case when ${orders.riderFailedAt} is not null then coalesce(nullif(${orders.riderNote}, ''), 'no reason given') end`,
        // Put on another day by the rider ("Dec 8"), while that day is to come.
        riderLater: sql<string | null>`case when ${orders.riderScheduledFor} > (now() at time zone ${timezone})::date then to_char(${orders.riderScheduledFor}, 'FMMon FMDD') end`,
        portalAt: orders.portalAt,
        dispatchedAt: orders.dispatchedAt,
        deliveredAt: orders.deliveredAt,
        deliveryCharge: orders.deliveryCharge,
        returnFee: orders.returnFee,
        exchangeOfId: orders.exchangeOfId,
        // For an exchange: the name of the order it replaces.
        exchangeOf: sql<string | null>`(
          select coalesce(x.tracking_number, '#' || x.number) from orders x
          where x.id = ${orders.exchangeOfId}
        )`,
        // The order (not a cancelled one) that was made to replace this one.
        exchangedWith: sql<string | null>`(
          select coalesce(x.tracking_number, '#' || x.number) from orders x
          where x.exchange_of_id = ${orders.id} and x.status <> 'cancelled' limit 1
        )`,
        refundBase: orders.refundBase,
        returnAmount: orders.returnAmount,
        cancelFee: orders.cancelFee,
        createdAt: orders.createdAt,
        customer: customers.name,
        phone: customers.phone,
      })
      .from(orders)
      .innerJoin(customers, eq(customers.id, orders.customerId))
      .leftJoin(deliveryCompanies, eq(deliveryCompanies.id, orders.deliveryCompanyId))
      .where(where)
      .orderBy(
        // The board has room for a few hundred cards. If there are ever
        // more, the ones kept are the orders still on their way, oldest
        // first: an old order waiting must never drop out of sight.
        ...(board
          ? [sql`(${orders.status} = 'delivered')`, asc(orders.createdAt)]
          : []),
        ...(board || sort === "date"
          ? []
          : [
              // Orders with nothing in that column go to the bottom either way.
              dir === "asc"
                ? sql`${sorts[sort].by} asc nulls last`
                : sql`${sorts[sort].by} desc nulls last`,
            ]),
        !board && sort === "date" && dir === "asc" ? asc(orders.createdAt) : desc(orders.createdAt),
        asc(orders.id),
      )
      .limit(board ? BOARD_SIZE : PAGE_SIZE)
      .offset(board ? 0 : (page - 1) * PAGE_SIZE),
    db
      .select({
        id: deliveryCompanies.id,
        name: deliveryCompanies.name,
        rate: deliveryCompanies.rate,
        openedFee: deliveryCompanies.openedFee,
        active: deliveryCompanies.active,
      })
      .from(deliveryCompanies)
      .orderBy(asc(deliveryCompanies.name)),
    // How many orders each filter would show, with the same search and dates.
    board
      ? Promise.resolve([] as { status: Status; orders: number }[])
      : db
          .select({ status: orders.status, orders: count() })
          .from(orders)
          .innerJoin(customers, eq(customers.id, orders.customerId))
          .where(rest)
          .groupBy(orders.status),
    board || !waitingNow?.size
      ? Promise.resolve([{ orders: 0 }])
      : db
          .select({ orders: count() })
          .from(orders)
          .innerJoin(customers, eq(customers.id, orders.customerId))
          .where(and(rest, inArray(orders.id, [...waitingNow.keys()]))),
  ]);

  // A page past the end (the list got shorter meanwhile): the last one instead.
  if (!board && total > 0 && (page - 1) * PAGE_SIZE >= total) {
    const last = Math.ceil(total / PAGE_SIZE);
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string" && key !== "page") query.set(key, value);
    }
    if (last > 1) query.set("page", String(last));
    redirect("/orders" + (query.size ? `?${query}` : ""));
  }

  // With one product picked: the pieces of it on the orders the list shows
  // (all of them, not only this page), by size and color.
  const countRows =
    only && !board
      ? await db
          .select({
            size: variants.size,
            color: variants.color,
            quantity: sql<number>`sum(${orderItems.quantity})::int`,
          })
          .from(orderItems)
          .innerJoin(variants, eq(variants.id, orderItems.variantId))
          .where(
            and(
              eq(variants.productId, productId!),
              inArray(
                orderItems.orderId,
                db
                  .select({ id: orders.id })
                  .from(orders)
                  .innerJoin(customers, eq(customers.id, orders.customerId))
                  .where(where),
              ),
            ),
          )
          .groupBy(variants.id, variants.size, variants.color)
      : [];
  const countSizes = sortSizes([...new Set(countRows.map((row) => row.size))]);
  const countLines = [...countRows]
    // By color, and within a color from the smallest size up.
    .sort(
      (a, b) =>
        (a.color ?? "").localeCompare(b.color ?? "") || countSizes.indexOf(a.size) - countSizes.indexOf(b.size),
    )
    .map((row) => ({ label: variantLabel(row), quantity: row.quantity }));

  // What is in each order on this page: "1 M Black, 2 XL Grey" per product.
  const lines = rows.length
    ? await db
        .select({
          orderId: orderItems.orderId,
          quantity: orderItems.quantity,
          productId: products.id,
          product: products.name,
          size: variants.size,
          color: variants.color,
          print: orderItems.print,
          printed: products.printed,
        })
        .from(orderItems)
        .innerJoin(variants, eq(variants.id, orderItems.variantId))
        .innerJoin(products, eq(products.id, variants.productId))
        .where(
          inArray(
            orderItems.orderId,
            rows.map((row) => row.id),
          ),
        )
        .orderBy(asc(products.name), asc(variants.createdAt))
    : [];
  const waiting =
    waitingNow ??
    (rows.some((row) => ["new", "confirmed", "packed"].includes(row.status))
      ? await waitingForStock()
      : new Map<string, { missing: number }[]>());
  const contents = new Map<string, { pieces: number; products: Map<string, string[]> }>();
  const toPack = new Set(
    rows.filter((row) => ["new", "confirmed", "packed"].includes(row.status)).map((row) => row.id),
  );
  // (The same size and color on two lines of an order is said once: a line
  // is split in two when only some of its pieces are returned or exchanged.)
  const counted = new Map<string, Map<string, Map<string, number>>>();
  for (const line of lines) {
    const entry = contents.get(line.orderId) ?? { pieces: 0, products: new Map() };
    entry.pieces += line.quantity;
    contents.set(line.orderId, entry);
    const byProduct = counted.get(line.orderId) ?? new Map<string, Map<string, number>>();
    const kinds = byProduct.get(line.product) ?? new Map<string, number>();
    // (A print still to be chosen is said while the order can be packed.)
    const kind = pieceWords({ ...line, printed: line.printed && toPack.has(line.orderId) });
    kinds.set(kind, (kinds.get(kind) ?? 0) + line.quantity);
    byProduct.set(line.product, kinds);
    counted.set(line.orderId, byProduct);
  }
  for (const [orderId, byProduct] of counted) {
    for (const [product, kinds] of byProduct) {
      contents
        .get(orderId)!
        .products.set(
          product,
          [...kinds].map(([kind, quantity]) => [quantity, kind].filter(Boolean).join(" ")),
        );
    }
  }
  const when = (date: Date | null) => (date ? formatDateTime(date, timezone) : null);

  // The board shows what is in an order as pictures: one for each product
  // in it (the small version of its "Main photo" if there is one, otherwise
  // its first photo, otherwise a frame from a video).
  const inOrder = new Map<string, Map<string, string>>();
  if (board) {
    for (const line of lines) {
      const mine = inOrder.get(line.orderId) ?? new Map<string, string>();
      mine.set(line.productId, line.product);
      inOrder.set(line.orderId, mine);
    }
  }
  const pictured = [...new Set([...inOrder.values()].flatMap((mine) => [...mine.keys()]))];
  // (The product is named in full inside the inner question: with one table
  // asked, its columns are written without the table, and "id" there would
  // be the photo's own.)
  const photoRows = pictured.length
    ? await db
        .select({
          id: products.id,
          photo: sql<string | null>`(
            select coalesce(${productMedia.thumbUrl}, ${productMedia.url}) from ${productMedia}
            where ${productMedia.productId} = "products"."id"
              and (${productMedia.kind} = 'image' or ${productMedia.thumbUrl} is not null)
            order by (${productMedia.tag} = 'Main photo') desc,
              (${productMedia.kind} = 'image') desc, ${productMedia.createdAt}
            limit 1
          )`,
        })
        .from(products)
        .where(inArray(products.id, pictured))
    : [];
  const photoOf = new Map(photoRows.map((row) => [row.id, row.photo]));
  const pictures = (orderId: string): OrderCard["pictures"] =>
    [...(inOrder.get(orderId) ?? [])].map(([productId, name]) => ({ name, src: photoOf.get(productId) ?? null }));

  // Each order written out for the Actions pop-up and the board.
  const stageOf = (status: Status): OrderCard["stage"] =>
    status === "new"
      ? "new"
      : status === "confirmed" || status === "packed"
        ? "portal"
        : status === "shipped"
          ? "dispatched"
          : status === "delivered"
            ? "delivered"
            : "closed";
  const said = (orderId: string) =>
    [...(contents.get(orderId)?.products ?? [])]
      .map(([product, what]) => `${product}: ${what.join(", ")}`)
      .join(" · ");
  // What the customer paid for the goods: on an exchange, what they paid on
  // the order it replaces; otherwise the COD, or the value if paid beforehand.
  const paidOf = (row: (typeof rows)[number]) =>
    Number(
      row.refundBase ??
        (row.payment === "cod" || row.exchangeOfId ? row.codAmount : row.total),
    );
  // Our own airway bill (the label our riders' parcels carry, not the
  // delivery company's): printed, or still to print for an order that is
  // with one of our riders and not delivered yet. Nothing for the rest.
  // Starred (highest priority): when, and by whom.
  const starOf = (row: (typeof rows)[number]) =>
    starWords(row.starredAt ? formatDateTime(row.starredAt, timezone) : null, row.starredByName);
  const ownAwb = (row: (typeof rows)[number]): OrderCard["ownAwb"] =>
    row.ownAwbAt
      ? { printed: true, words: `Our AWB was printed ${formatDateTime(row.ownAwbAt, timezone)}${row.ownAwbByName ? ` by ${row.ownAwbByName}` : ""}` }
      : row.riderId && ["new", "confirmed", "packed", "shipped"].includes(row.status)
        ? { printed: false, words: "Our AWB is not printed yet for this order. Print it with Create AWB on the Order Board." }
        : null;
  // Packing, as the pop-up and the cards say it.
  const packing = (row: (typeof rows)[number]): NonNullable<OrderCard["packing"]> => ({
    packedAt: row.packedAt
      ? `${formatDateTime(row.packedAt, timezone)}${row.packedByName ? ` by ${row.packedByName}` : ""}`
      : null,
    holdAt: row.packHoldAt
      ? `since ${formatDateTime(row.packHoldAt, timezone)}${row.packHoldByName ? ` by ${row.packHoldByName}` : ""}`
      : null,
  });
  // Every time our own airway bill of an order on the board was printed,
  // the latest first.
  const printed = new Map<string, { at: string; by: string | null }[]>();
  const withAwb = board ? rows.filter((row) => row.ownAwbAt).map((row) => row.id) : [];
  if (withAwb.length > 0) {
    const prints = await db
      .select({ orderId: ownAwbPrints.orderId, at: ownAwbPrints.at, by: ownAwbPrints.byName })
      .from(ownAwbPrints)
      .where(inArray(ownAwbPrints.orderId, withAwb))
      .orderBy(desc(ownAwbPrints.at));
    for (const print of prints) {
      const list = printed.get(print.orderId) ?? [];
      list.push({ at: formatDateTime(print.at, timezone), by: print.by });
      printed.set(print.orderId, list);
    }
  }
  // The tickets of these orders that are not done yet.
  const ticketsOf = await activeTickets(rows.map((row) => row.id));
  const card = (row: (typeof rows)[number]): OrderCard => ({
    id: row.id,
    number: row.number,
    tickets: (ticketsOf.get(row.id) ?? []).map((one) => ({
      id: one.id,
      name: ticketName(one.number),
      words: `${kindLabel[one.kind]}, ${statusLabel[one.status]}`,
    })),
    name: orderName(row.ref, row.number),
    customer: row.customer,
    phone: row.phone,
    stage: stageOf(row.status),
    status: row.status,
    shopifyCancelled: row.shopifyCancelled,
    exchangedWith: row.exchangedWith,
    place: [row.city, row.area].filter(Boolean).join(" · "),
    contents: said(row.id),
    cod:
      row.payment === "cod" || row.exchangeOfId ? formatMoney(row.codAmount, currency) : "Paid",
    paid: paidOf(row),
    exchangeOf: row.exchangeOf,
    missing: (waiting.get(row.id) ?? []).reduce((sum, one) => sum + one.missing, 0),
    company: row.company ?? (row.riderName ? `Rider · ${row.riderName}` : null),
    companyId: row.companyId,
    riderId: row.riderId,
    outWay: row.outWay === "rider" || row.outWay === "company" ? row.outWay : null,
    rider: row.riderName,
    riderCash: row.riderCash === null ? null : Number(row.riderCash),
    riderNote: row.riderNote,
    riderLater: row.riderLater,
    codDue: row.payment === "cod" || row.exchangeOfId ? Number(row.codAmount) : 0,
    paidToOffice: paidToOffice(row),
    portalAt: when(row.portalAt),
    dispatchedAt: when(row.dispatchedAt),
    deliveredAt: when(row.deliveredAt),
    deliveryCharge: row.deliveryCharge === null ? null : Number(row.deliveryCharge),
    // In the file for the delivery company's system, and not confirmed yet.
    exported: row.status === "new" && row.awbExportedAt !== null,
    ownAwb: ownAwb(row),
    packing: packing(row),
    gift: row.giftNote ? giftWords(row.giftNote, row.giftSize) : null,
    star: starOf(row),
    deliveryTime: row.deliveryTime,
    ...(board && { pictures: pictures(row.id), madeAt: row.createdAt.getTime() }),
    // The board's pop-up shows the rest of the order too.
    ...(board && {
      facts: {
        ref: row.ref,
        date: formatDateTime(row.createdAt, timezone),
        phone2: row.phone2,
        city: row.city,
        area: row.area,
        street: row.street,
        address: row.shippingAddress,
        instruction: row.instruction,
        deliveryTime: row.deliveryTime,
        pin: row.pinLocation,
        pinAt: row.pinLat !== null && row.pinLon !== null ? { lat: row.pinLat, lon: row.pinLon } : null,
        products: [...(contents.get(row.id)?.products ?? [])],
        codPlain:
          row.payment === "cod" || row.exchangeOfId ? Number(row.codAmount).toFixed(2) : null,
        note: row.notes,
        awb: {
          number: ownAwbNumber(row.number),
          // The orders Create AWB lists: with one of our riders and not
          // delivered yet, or still New.
          canPrint:
            row.status === "new" ||
            (!!row.riderId && ["confirmed", "packed", "shipped"].includes(row.status)),
          prints:
            printed.get(row.id) ??
            (row.ownAwbAt ? [{ at: formatDateTime(row.ownAwbAt, timezone), by: row.ownAwbByName }] : []),
        },
      },
    }),
  });
  // The company an order went with stays choosable for it even after it
  // was taken off the list in Settings.
  const companiesFor = (used: (string | null)[]) =>
    companies
      .filter((company) => company.active || used.includes(company.id))
      .map((company) => ({
        id: company.id,
        name: company.name,
        rate: Number(company.rate),
        openedFee: Number(company.openedFee),
      }));

  // The address of the list with something changed: the filter, the sorting
  // or the page. Everything not named stays as it is.
  const listHref = (change: {
    status?: string;
    q?: string;
    sort?: SortKey;
    dir?: Direction;
    page?: number;
    // "" (all time), "today", "yesterday" or "7"; days of one's own stay unless this is given.
    when?: string;
  }) => {
    const next = { status: filter.key, q, sort, dir, page: 1, ...change };
    const query = new URLSearchParams();
    if (next.status) query.set("status", next.status);
    if (only) query.set("product", productId!);
    if (shopifyCancelled) query.set("shopify", "cancelled");
    if (next.q) query.set("q", next.q);
    if (change.when !== undefined) {
      if (change.when) query.set("when", change.when);
    } else if (period === "custom") {
      if (from) query.set("from", from);
      if (to) query.set("to", to);
    } else if (period) {
      query.set("when", period);
    }
    if (next.sort !== "order" || next.dir !== "desc") {
      query.set("sort", next.sort);
      query.set("dir", next.dir);
    }
    if (next.page > 1) query.set("page", String(next.page));
    const text = query.toString();
    return text ? `/orders?${text}` : "/orders";
  };
  const pageHref = (target: number) => listHref({ page: target });
  // New orders that were exported for the delivery company's system and
  // still wait to be confirmed as created there (the board holds every New order).
  const awbWaiting = board
    ? rows.filter((row) => row.status === "new" && row.awbExportedAt !== null).length
    : 0;

  // Tight cells: this list is worked from all day.
  // Light lines between the columns, like a spreadsheet.
  const line = " border-r border-stone-200 last:border-r-0";
  const head =
    "px-2.5 py-2 text-left text-xs font-semibold whitespace-nowrap text-stone-600 bg-stone-50" + line;
  const cell = "px-2.5 py-2" + line;
  // A column heading that sorts the list by that column; again to turn it round.
  const heading = (key: SortKey, label: string, className = "") => {
    const on = sort === key;
    const Arrow = !on ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <th
        className={head + className}
        aria-sort={on ? (dir === "asc" ? "ascending" : "descending") : undefined}
      >
        <Link
          href={listHref({
            sort: key,
            dir: on ? (dir === "asc" ? "desc" : "asc") : sorts[key].first,
          })}
          data-sort={key}
          title={`Sort by ${label.toLowerCase()}`}
          className={
            "group inline-flex items-center gap-1 hover:text-brand " + (on ? "text-brand" : "")
          }
        >
          {label}
          <Arrow
            className={"size-3 " + (on ? "" : "text-stone-400 opacity-60 group-hover:opacity-100")}
          />
        </Link>
      </th>
    );
  };

  // How many orders each filter shows, for the dates and search in use.
  const countOf = (f: (typeof filters)[number]) =>
    f.key === "nostock"
      ? short.orders
      : perStatus
          .filter((one) => !f.statuses || f.statuses.includes(one.status))
          .reduce((sum, one) => sum + one.orders, 0);
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  // This list's own address, remembered for the way back from an order.
  const here = new URLSearchParams();
  for (const key of ["view", "status", "product", "shopify", "q", "with", "when", "from", "to", "sort", "dir", "page"]) {
    const value = params[key];
    if (typeof value === "string" && value) here.set(key, value);
  }

  return (
    <>
      <Fresh at={builtAt()} />
      {/* The board follows what riders and the others do, within seconds. */}
      {board && <Live of="board" stamp={boardStamp} every={30000} />}
      <RememberList href={here.size ? `/orders?${here}` : "/orders"} />
      {/* The top bar already says where this is; the page starts with its
          controls. (The heading stays for screen readers.) */}
      <h1 className="sr-only">
        {board ? "Order Board" : filter.key === "returned" ? "Returned Orders" : "Orders"}
      </h1>

      {only && (
        <p
          data-product-filter
          className="card mb-3 flex flex-wrap items-center gap-2 border-brand-100 bg-brand-50 px-3 py-2 text-sm"
        >
          Showing only orders that contain <b>{only.name}</b>.
          <Link href={`/inventory/${productId}`} className="font-semibold text-brand hover:underline">
            Back to the product
          </Link>
          <Link href="/orders" className="ml-auto font-semibold text-brand hover:underline">
            Show all orders
          </Link>
        </p>
      )}

      {shopifyCancelled && (
        <p
          data-shopify-cancelled-filter
          className="card mb-3 flex flex-wrap items-center gap-2 border-brand-100 bg-brand-50 px-3 py-2 text-sm"
        >
          <span>
            Showing only orders <b>cancelled in Shopify</b> that are still open here.
          </span>
          <Link
            href={board ? "/orders?view=board" : "/orders"}
            className="ml-auto font-semibold text-brand hover:underline"
          >
            Show all orders
          </Link>
        </p>
      )}

      {board ? (
        // The board is one screen: only its filters, search and tools.
        // (Create Order and the list are in the menu.)
        <div
          className="mb-2 flex items-center gap-2 max-md:flex-col-reverse max-md:items-stretch md:flex-wrap"
          data-order-controls
        >
          {awbWaiting > 0 && <AwbWaiting count={awbWaiting} />}
          {/* The board's tools: on a phone they slide sideways in one row; on
              a narrow laptop they take a line of their own, on the right. */}
          <div className="m-slide flex shrink-0 items-center gap-2 md:order-3 md:ml-auto md:max-w-full md:flex-wrap md:justify-end" data-board-tools>
            <FindDuplicates />
            {updatesFromFile(user.role) && (
              <UploadStatus
                quiet
                companies={companies.filter((one) => one.active).map((one) => ({ id: one.id, name: one.name }))}
              />
            )}
            <ExportAwb waiting={awbWaiting} />
            <BoardMap />
            <CreateAwb />
            <ScanPack />
          </div>
          <div className="flex shrink-0 gap-2 max-md:flex-col md:order-2">
            <BoardFilter
              value={carrier}
              companies={companies.filter((one) => one.active || carrier === "c:" + one.id)}
              riders={boardRiders}
            />
            <BoardCities chosen={boardCities} cities={cityChoices} />
            <OrderSearch q={q} />
            {!logistics && <OrderLookup />}
          </div>
        </div>
      ) : (
        <>
      {/* The search and Create Order keep the top right corner; the filters
          take the rest of the line and wrap under themselves when they
          don't fit. */}
      <div
        className="mb-2 flex flex-wrap items-start gap-x-3 gap-y-2 max-md:flex-col-reverse max-md:flex-nowrap max-md:items-stretch md:flex-nowrap"
        data-order-controls
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <div
          data-view-toggle
          className="flex overflow-hidden rounded-lg border border-stone-200 bg-white text-xs font-semibold"
        >
          {[
            // What is being searched for stays when the view is switched.
            { on: !board, href: board ? listHref({ status: "" }) : listHref({}), label: "List", icon: List },
            {
              on: board,
              href: "/orders?" + new URLSearchParams({ view: "board", ...(q && { q }) }),
              label: "Board",
              icon: Columns3,
            },
          ].map((view) => (
            <Link
              key={view.label}
              href={view.href}
              aria-current={view.on ? "true" : undefined}
              className={
                "flex items-center gap-1.5 px-3 py-1.5 " +
                (view.on ? "bg-brand text-white" : "text-stone-700 hover:bg-stone-100")
              }
            >
              <view.icon className="size-3.5" /> {view.label}
            </Link>
          ))}
        </div>
        <div className={"m-slide flex flex-wrap gap-1" + (board ? " hidden" : "")} data-order-filters>
          {filters.map((f) => (
            <Link
              key={f.key}
              href={listHref({ status: f.key })}
              data-filter={f.key || "all"}
              className={
                "rounded-full px-3 py-1.5 text-xs font-medium " +
                (filter.key === f.key
                  ? "bg-brand text-white"
                  : "bg-stone-200/70 text-stone-700 hover:bg-stone-200")
              }
            >
              {f.label}{" "}
              <span
                data-count
                className={"tabular-nums " + (filter.key === f.key ? "opacity-80" : "text-stone-500")}
              >
                ({countOf(f)})
              </span>
            </Link>
          ))}
        </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2 max-md:ml-0">
          <OrderSearch q={q} />
          <OrderLookup />
          <FindDuplicates />
          {/* On a phone Create Order is the round button in the bottom bar. */}
          <Link href="/orders/new" className="btn max-md:hidden">
            Create Order
          </Link>
        </div>
      </div>
        </>
      )}

      {/* When the orders were taken. */}
      {!board && (
        <div className="m-slide mb-2 flex flex-wrap items-center gap-1" data-order-period>
          {[
            { key: "today", label: "Today" },
            { key: "yesterday", label: "Yesterday" },
            { key: "7", label: "Last 7 days" },
            { key: "", label: "All time" },
          ].map((option) => (
            <Link
              key={option.key}
              href={listHref({ when: option.key })}
              data-when={option.key || "all"}
              className={
                "rounded-full px-3 py-1 text-xs font-medium " +
                (period === option.key
                  ? "bg-brand text-white"
                  : "bg-stone-200/70 text-stone-700 hover:bg-stone-200")
              }
            >
              {option.label}
            </Link>
          ))}
          {period === "custom" && (
            <span
              data-when="custom"
              className="flex items-center gap-1 rounded-full bg-brand py-1 pr-1 pl-3 text-xs font-medium text-white"
            >
              {from && to
                ? from === to
                  ? dayLabel(from)
                  : `${dayLabel(from)} – ${dayLabel(to)}`
                : from
                  ? `From ${dayLabel(from)}`
                  : `Until ${dayLabel(to)}`}
              {/* The cross takes the dates off again. */}
              <Link
                href={listHref({ when: "" })}
                data-when-clear
                aria-label="Clear the dates"
                title="Clear the dates"
                className="flex size-5 items-center justify-center rounded-full hover:bg-white/25"
              >
                <X className="size-3.5" strokeWidth={2.6} />
              </Link>
            </span>
          )}
          <CustomPeriod from={from} to={to} today={today} active={period === "custom"} />
          {/* Only the orders that contain one product. */}
          <ProductFilter products={pickable} picked={only ? productId : null} />
          {/* With one product picked: its pieces on the orders shown, added up. */}
          {only && (
            <ItemCount
              product={only.name}
              showing={[
                filter.label,
                period === "today"
                  ? "Today"
                  : period === "yesterday"
                    ? "Yesterday"
                    : period === "7"
                      ? "Last 7 days"
                      : period === "custom"
                        ? from && to
                          ? from === to
                            ? dayLabel(from)
                            : `${dayLabel(from)} – ${dayLabel(to)}`
                          : from
                            ? `From ${dayLabel(from)}`
                            : `Until ${dayLabel(to)}`
                        : "All time",
                ...(q ? [`“${q}”`] : []),
              ].join(" · ")}
              orders={total}
              lines={countLines}
            />
          )}
        </div>
      )}
      {!board && filter.key === "returned" && (
        <p className="mb-2 text-xs text-stone-500" data-order-hint>
          Orders that came back. Their items go back into stock when they are marked as received.
        </p>
      )}

      {board ? (
        <OrderBoard
          limited={logistics}
          currency={currency}
          hidden={Math.max(0, total - rows.length)}
          // Newest first inside each column, as on the list.
          cards={[...rows]
            .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
            .map(card)}
          companies={companiesFor(rows.map((row) => row.companyId))}
        />
      ) : rows.length === 0 ? (
        <Empty
          title={
            filter.key === "returned" && !q
              ? "No returns"
              : filter.key === "nostock" && !q
                ? "No order is waiting for stock"
                : q || filter.key || only
                ? "Nothing found"
                : "No orders yet"
          }
        >
          {filter.key === "returned" &&
            !q &&
            "To record a return, open a delivered order's Actions and choose Create Return."}
          {!q && !filter.key && !only && "Orders you create will show up here."}
          {only && !q && `No order here contains ${only.name}.`}
        </Empty>
      ) : (
        <div className="card overflow-x-auto" data-orders>
          {/* "m-orders": on a phone each order is a card (see globals.css). */}
          <table className="m-orders w-full text-[13px] leading-snug">
            <thead className="border-b border-stone-200">
              <tr>
                {heading("date", "Date", " w-px")}
                {heading("order", "Order", " w-px")}
                {heading("customer", "Customer")}
                {heading("items", "Items", " w-px text-center")}
                {heading("instruction", "Instruction")}
                {heading("description", "Description")}
                {heading("address", "Address")}
                {heading("cod", "COD", " w-px text-right")}
                {heading("actions", "Actions", " w-px")}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {rows.map((row) => {
                const inside = contents.get(row.id);
                const shut = row.status === "cancelled" || row.status === "returned";
                return (
                  <ClickableRow
                    key={row.id}
                    href={`/orders/${row.id}`}
                    data-order={row.number}
                    className="align-top hover:bg-brand-50/60"
                  >
                    <td className={cell + " whitespace-nowrap text-stone-600"}>
                      {formatDate(row.createdAt, timezone)}
                    </td>
                    <td className={cell + " whitespace-nowrap"}>
                      <Link
                        href={`/orders/${row.id}`}
                        className="font-bold tabular-nums hover:text-brand hover:underline"
                      >
                        {orderName(row.ref, row.number)}
                      </Link>
                      {row.ref && <CopyButton text={row.ref} label="order number" />}
                      {row.shopifyName && (
                        <span
                          data-shopify-name
                          title="The number the customer was given in the Shopify store"
                          className="block text-[11px] font-medium text-stone-500"
                        >
                          Shopify {row.shopifyName}
                        </span>
                      )}
                      {row.shopifyCancelled && (
                        <span
                          data-shopify-cancelled
                          title="The store cancelled it. Cancel it here too, or leave it if it should still go out."
                          className="mt-0.5 inline-block rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-rose-800"
                        >
                          Cancelled in Shopify
                        </span>
                      )}
                      <span className="mt-0.5 flex items-center">
                        <OrderBadge status={row.status} exchanged={row.exchangedWith !== null} />
                        {row.exchangeOf && <ExchangeInfo of={row.exchangeOf} />}
                      </span>
                      {ownAwb(row) && (
                        <span
                          data-own-awb={ownAwb(row)?.printed ? "printed" : "missing"}
                          title={ownAwb(row)?.words}
                          className={
                            "mt-1 mr-1 inline-block rounded px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap " +
                            (ownAwb(row)?.printed ? "bg-yellow-200 text-yellow-900" : "bg-stone-200 text-stone-700")
                          }
                        >
                          {ownAwb(row)?.printed ? "AWB printed" : "AWB not printed"}
                        </span>
                      )}
                      {["new", "confirmed", "packed"].includes(row.status) && row.packedAt && (
                        <span
                          data-packed
                          title={`Packed ${packing(row).packedAt}`}
                          className="mt-1 mr-1 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-emerald-800"
                        >
                          Packed
                        </span>
                      )}
                      {["new", "confirmed", "packed"].includes(row.status) && row.packHoldAt && (
                        <span
                          data-pack-hold
                          title={`On hold for packing ${packing(row).holdAt}`}
                          className="mt-1 mr-1 inline-block rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-semibold whitespace-nowrap text-red-800"
                        >
                          On hold for packing
                        </span>
                      )}
                      {starOf(row) && row.status !== "delivered" && (
                        <span
                          data-star
                          title={starOf(row) ?? undefined}
                          className="mt-1 mr-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 align-bottom text-[11px] font-semibold whitespace-nowrap text-amber-900"
                        >
                          <Star className="size-3 fill-amber-500 text-amber-500" /> Star
                        </span>
                      )}
                      {row.giftNote && (
                        <span
                          data-gift
                          title={`Gift: ${giftWords(row.giftNote, row.giftSize)}`}
                          className="mt-1 mr-1 inline-flex items-center gap-1 rounded bg-pink-100 px-1.5 py-0.5 align-bottom text-[11px] font-semibold whitespace-nowrap text-pink-800"
                        >
                          <Gift className="size-3" /> Gift
                        </span>
                      )}
                    </td>
                    <td className={cell}>
                      <span className="block whitespace-nowrap">
                        <span className="font-semibold">{row.customer}</span>
                        <CopyButton text={row.customer} label="name" />
                      </span>
                      {row.phone && (
                        <span className="block text-xs whitespace-nowrap text-stone-500">
                          {row.phone}
                          <CopyButton text={row.phone} label="mobile" />
                        </span>
                      )}
                      {row.phone2 && (
                        <span className="block text-xs whitespace-nowrap text-stone-500">
                          {row.phone2}
                          <CopyButton text={row.phone2} label="second mobile" />
                        </span>
                      )}
                    </td>
                    <td className={cell + " text-center font-bold tabular-nums"}>
                      {inside?.pieces ?? 0}
                    </td>
                    <td className={cell + " max-w-44 text-stone-700"}>
                      {row.instruction ? (
                        <>
                          {row.instruction}
                          <CopyButton text={row.instruction} label="instruction" />
                        </>
                      ) : (
                        "—"
                      )}
                      <EditInstruction
                        orderId={row.id}
                        name={orderName(row.ref, row.number)}
                        instruction={row.instruction}
                      />
                    </td>
                    <td className={cell + " max-w-56"} data-order-contents>
                      {inside
                        ? [...inside.products].map(([product, what], index, all) => (
                            <span key={product} className="block">
                              <span className="block text-[11px] text-stone-500">{product}</span>
                              <span className="text-xs font-semibold">{what.join(", ")}</span>
                              {/* One button copies everything in the order, each
                                  product by name with its pieces: "Mens Trouser
                                  Wideleg - 1 S Black, 1 S Grey". */}
                              {index === all.length - 1 && (
                                <CopyButton
                                  label="description"
                                  text={all
                                    .map(([name, items]) => `${name} - ${items.join(", ")}`)
                                    .join("; ")}
                                />
                              )}
                            </span>
                          ))
                        : "—"}
                      {row.notes && (
                        <span className="mt-0.5 block text-[11px] text-stone-500 italic">{row.notes}</span>
                      )}
                    </td>
                    <td className={cell + " max-w-52 text-xs"} data-order-address>
                      {row.city || row.area || row.street ? (
                        <>
                          {/* Area with the city's code beside it, to keep the row short. */}
                          {(row.area || row.city) && (
                            <span className="block font-semibold" title={row.city ?? undefined}>
                              {[row.area, cityCode(row.city)].filter(Boolean).join(", ")}
                            </span>
                          )}
                          {row.street && (
                            <span className="block text-stone-600">
                              {row.street}
                              <CopyButton text={row.street} label="street address" />
                            </span>
                          )}
                        </>
                      ) : (
                        (row.shippingAddress ?? "—")
                      )}
                    </td>
                    <td className={cell + " text-right font-bold whitespace-nowrap tabular-nums"}>
                      {row.payment === "cod" || row.exchangeOfId
                        ? formatMoney(row.codAmount, currency)
                        : "Paid"}
                    </td>
                    <td className={cell}>
                      {shut ? (
                        <Link href={`/orders/${row.id}`} className="btn-secondary btn-sm">
                          Open
                        </Link>
                      ) : (
                        <OrderActions
                          currency={currency}
                          companies={companiesFor([row.companyId])}
                          order={card(row)}
                        />
                      )}
                      {row.status === "returned" && row.deliveredOn && (
                        <span
                          className={
                            "mt-1 block text-xs whitespace-nowrap " +
                            (row.refundSentAt ? "text-stone-500" : "font-semibold text-amber-700")
                          }
                        >
                          Refund{" "}
                          {formatMoney(
                            Math.max(
                              Number(row.returnAmount ?? paidOf(row)) - Number(row.returnFee ?? 0),
                              0,
                            ),
                            currency,
                          )}
                          {row.refundSentAt ? " sent" : " to send"}
                        </span>
                      )}
                      {row.status === "cancelled" && row.cancelFee !== null && (
                        <span className="mt-1 block text-xs whitespace-nowrap text-stone-500">
                          Opened: {formatMoney(row.cancelFee, currency)} charged
                        </span>
                      )}
                    </td>
                  </ClickableRow>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {!board && <Pager page={page} pageSize={PAGE_SIZE} total={total} href={pageHref} />}
    </>
  );
}
