# SATHUN GLOBAL — Retail and Wholesale: assessment, changes and release plan

Date: 21 December 2026

This document answers point 16 of your requirements letter (technical assessment, required changes, implementation plan, timeline and testing environment) and reports where each requirement stands today.

**Status in one paragraph.** The pricing, minimum-order, stock and ordering logic has been rebuilt on the server, and the supplier form, product page, cart and checkout have been rebuilt on top of it for both the website and the mobile app. The rules have passed 92 automated checks against a test database. Nothing has been released yet: the work has not been installed on the live marketplace, and it has not yet been tested by hand in a browser, on a phone, or with a real card payment. That hands-on testing is the next step and will happen on a separate testing environment that you can use yourselves.

## 1. What was wrong with the existing system

| Problem | Effect |
|---|---|
| One fixed structure for every product: a retail price, an optional wholesale price and a single minimum order | A supplier could not choose Retail only, Wholesale only or both per product, and could not set several wholesale price levels |
| Prices, minimums and totals were calculated in the browser or app, and the order was written from there | The amount charged depended on what the device sent. Minimum order and stock rules could be bypassed, and the price on the product page, in the cart and on the order could differ |
| Stock was reduced by the device after payment | Two buyers could buy the last units at the same time; a cancelled order did not put stock back |
| Colours and sizes were only text labels | No separate SKU, stock or price per variation |
| Any signed-in user could change their own account type through the API | A personal account could give itself wholesale prices, or administrator rights |
| Currencies without decimals (for example Japanese yen) were sent to the payment provider multiplied by 100 | Overcharging in those currencies, and wrong supplier payouts |

## 2. What has been changed

**One place decides the price.** A single server function works out, for a given product, variation, buyer and quantity, whether the purchase is allowed, which price applies and which minimum applies. The product page and cart show the same calculation; checkout and the final order use the server's answer only.

**Checkout runs on the server.** When the buyer starts checkout the server prices the cart, checks every minimum and stock level, and reserves the stock for 30 minutes. The card is charged exactly that amount. The order is created only after the payment provider confirms the payment. If the buyer closes the page after paying, the order is still created. If stock has run out in the meantime, the payment is refunded automatically.

**Per-product selling option.** Each product is Retail only, Wholesale only, or Retail and Wholesale, chosen by the supplier and changeable later.

**Wholesale price levels.** Any number of levels per product (for example 100 units at 0.50, 500 at 0.45, 1000 at 0.40). The level reached applies to the whole quantity.

**Variations.** The supplier names the options of a product freely (Colour, Pattern, Model, Capacity or anything else) and types their own values; nothing is limited to a fixed list. Each variation can have its own picture, SKU, stock, retail price, wholesale price and price levels. The product's stock is always the total of its variations.

**Variation pictures on the product page.** Variations that have a picture are shown as picture buttons. Pointing at a button (or tapping it on a phone) shows that variation's available stock and the minimum order that applies to the buyer; choosing it shows its picture in the gallery. The sample variation names that the old product page displayed on every product ("Standard Edition", "Slate Gray" and similar), which were not the supplier's own, have been removed.

**Shared stock.** Retail and wholesale orders draw from the same stock. Stock is reserved at checkout, cannot be oversold, and returns when a checkout is abandoned or an order is cancelled before it ships.

**Account protection.** Account types can no longer be changed by the account holder. Business accounts are approved by an administrator.

## 3. The rules as implemented

These follow your letter and your answers of this week.

1. **Wholesale prices are only for registered and approved business accounts.** A personal account pays the retail price at any quantity. Choosing "Business" at sign-up, or registering a company later, creates a request; an administrator approves or declines it in the Users screen. Business accounts that exist today are treated as approved.
2. **Wholesale Only products are hidden from personal accounts and from visitors who are not signed in.** They are visible to approved business accounts, administrators and the supplier who owns them. This is enforced in the database, so it applies to every list, search and product page on the website and in the app.
3. **Price levels on variations.** One set of levels on the product applies to all variations. A supplier may give a variation its own wholesale price and its own levels.
4. **The wholesale minimum is counted on the product total across all variations.** With a minimum of 100, an order of 50 in size M and 50 in size L is accepted.
5. **Any whole quantity may be ordered** from the minimum up to the available stock. The quantities of the price levels are thresholds, not fixed packs: with levels at 100, 500 and 1,000 units, an order of 150 units pays the 100-unit price on all 150. The retail minimum is 1 unless the supplier sets another.
6. **Stock and minimum order are separate.** A product can have 30 units in stock and a wholesale minimum of 100; it then cannot be ordered at wholesale until stock allows it.

## 4. Points that need your approval

Your letter asks that nothing is implemented differently without your approval. These are the places where a decision had to be made:

| # | Decision taken | Why |
|---|---|---|
| A | A variation no longer has its own minimum order. The minimum belongs to the product and is counted on the total. | Your letter (point 9) mentioned a minimum per variation; your later answer says the minimum is the product total. The two cannot both apply, so the later answer was followed. |
| B | When a variation has its own price levels, the level it reaches is decided by the product total, not by that variation's own quantity. Example: 75 Red and 25 Gold is 100 units, so Gold receives its own price for 100 units. | Consistent with counting the minimum on the product total. This can be changed to the variation's own quantity if you prefer. |
| C | On a Retail and Wholesale product, a business account ordering fewer units than the wholesale minimum is not refused: it pays the retail price. | Otherwise a business account could buy less than a personal account can. |
| D | Stock returns automatically only when an order is cancelled before it has shipped. | A shipped parcel is not back on the shelf until it is physically returned. |
| E | A new business account has no wholesale access until an administrator approves it. | Your answer says "registered and approved". |
| F | A product has up to two option groups (for example Pattern and Size), each named by the supplier, and every combination of their values is one variation. | Two groups cover the usual cases. A third group can be added if you need it. |
| G | The wholesale minimum next to a variation is shown to approved business accounts only. A personal account sees the retail minimum when it is above 1. | Wholesale terms are not shown to personal accounts (rule 1). |

## 5. Existing data

- Existing products keep working without any action by suppliers. A product that has a wholesale price becomes "Retail and Wholesale"; one without becomes "Retail only". Prices, minimums and stock are unchanged.
- Existing customer, business and supplier accounts are unchanged. Existing business accounts keep their wholesale access.
- Existing orders are unchanged.
- The database changes only add structure. Nothing is deleted. They can be run more than once safely.

## 6. Your 22 test scenarios

"Rule check passed" means the rule passed an automated check against a test database. Every scenario still has to be run by hand, end to end, on the testing environment before release; none has been yet.

| # | Scenario | Built | Rule check | Hand test on testing environment |
|---|---|---|---|---|
| 1 | Retail-only product upload and individual purchase | Yes | Passed | To do |
| 2 | Wholesale-only product with a 100-piece minimum | Yes | Passed | To do |
| 3 | Retail and Wholesale on the same listing | Yes | Passed | To do |
| 4 | Different selling options for different products of one supplier | Yes | Passed | To do |
| 5 | Create, change and delete wholesale price levels | Yes | Not covered | To do |
| 6 | Automatic bulk price calculation | Yes | Passed | To do |
| 7 | Quantities between price thresholds | Yes | Passed | To do |
| 8 | Product page display | Yes | Not covered | To do |
| 9 | Variations and SKU per variation | Yes | Passed | To do |
| 10 | Separate retail and wholesale minimum | Yes | Passed | To do |
| 11 | Mixed retail and wholesale cart | Yes | Passed | To do |
| 12 | Price recalculation when quantity changes | Yes | Passed (server); screens not covered | To do |
| 13 | Add to Cart and Checkout validation | Yes | Passed (checkout); Add to Cart not covered | To do |
| 14 | Orders below the minimum are refused | Yes | Passed | To do |
| 15 | Orders above available stock are refused | Yes | Passed | To do |
| 16 | Stock deduction after retail and wholesale orders | Yes | Passed | To do |
| 17 | Stock restoration after cancellation | Yes | Passed | To do |
| 18 | Editing a product and changing its selling option | Yes | Passed (rules); form not covered | To do |
| 19 | Supplier dashboard | Product form and product list updated; the other dashboard pages are unchanged | Not covered | To do |
| 20 | Desktop, tablet and mobile | Website and mobile app both updated | Not covered | To do |
| 21 | Server-side validation | Yes | Passed | To do |
| 22 | Same price on product page, cart, checkout and order | Yes | Passed (checkout and order); screens not covered | To do |

## 7. Release plan and timeline

Working days, counted from the day the testing environment is available.

| Step | What happens | Time |
|---|---|---|
| 1 | Testing environment: a separate copy of the database and website, with test payment keys, where nothing touches the live marketplace | 1 day |
| 2 | Hand testing of all 22 scenarios on website and mobile app, with test card payments, and correction of what is found | 3 to 4 days |
| 3 | Your own verification on the testing environment | As long as you need |
| 4 | Release to the live marketplace after your approval: database changes first, then the payment functions, then the website | 1 day |
| 5 | New mobile app version submitted to the app stores | Submission 1 day; store review time is outside our control |
| 6 | Once the old app versions are no longer in use, the old checkout route is closed permanently | After step 5 |

Between step 4 and step 6, people who still use an old version of the mobile app can keep ordering through the old route. Products with variations cannot be ordered correctly from an old app version, so variations should be switched on for a product only after the new app version is available.

## 8. Not part of this work

- Email notifications to suppliers and customers (needs an email provider and domain settings).
- Website speed: the main cause is that the web server is in Europe and the database is in Asia. Moving the database is a separate, planned operation.
- Mobile administrator screens for approving business accounts: approval is done in the website's administrator panel. In the mobile app an administrator can approve by changing the account's role to B2B.
