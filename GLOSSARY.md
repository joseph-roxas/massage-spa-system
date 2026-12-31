# Massage Spa

The day-to-day operation of a single franchise branch: booking guests to therapists, taking payment, paying staff, and tracking stock, expenses and royalty.

## People

**Staff**:
Everyone who works at the shop: Therapists and Receptionists. One record per person, whatever their role over time. Most Staff never log in; they only use the Clock-in Screen.
_Avoid_: Employee, worker

**Employment History**:
A Staff member's roles over time, each with its from and to dates and its own pay terms (Therapist class, daily rate, contribution base, CA Repayment). The role on a date decides which Pay Week that day is paid in; the hire date stays the start of continuous service.
_Avoid_: Role history, job record

**Role change**:
A new entry in a Staff member's Employment History from a given date, today or earlier: the old role ends the day before. Never a new Staff record. A day belongs to one role only, so in the week of the change each Pay Week pays only its own role's days. Not Leaving: Final pay is for someone who has left.
_Avoid_: Transfer, new hire, re-hire

**Leaving**:
A Staff member no longer working at the shop: Resigned, Terminated or Other (e.g. retirement), with their last day worked and the Super Admin's private comments. Deactivating records it and disables their login. Moving to another position is a Role change, not Leaving. The Staff profile says which it was; a Certificate of Employment gives only dates and roles.
_Avoid_: Deactivated for a new position, separation

**Emergency Contact**:
The person to call if something happens to a Staff member: a name, who they are to them, and a number.

**User**:
A login account for the system, held by the Super Admin, a Receptionist, or the shared Reliever Login. A User logs in with a Username and has one role, which the Super Admin can change. A User may also be a Staff member, but the two are separate records.
_Avoid_: Account, staff login

**Username**:
What a User types to log in, chosen at sign-up (first-last by default) and changeable by the Super Admin. Never two alike.
_Avoid_: Login name, user ID

**Reliever Login**:
The one User shared by every Reliever to run the front desk on a Relief Shift.
_Avoid_: Reliever account, guest login

**Super Admin**:
The owner account with unrestricted access; also the only recipient of user-approval requests.
_Avoid_: Admin, owner account

**Receptionist**:
A staff member on a fixed daily rate who runs the front desk: bookings, sales, therapist DTR, Take-out Requests and Receiving, therapist payroll, cash-outs and Cash Handovers. Never buys stock.
_Avoid_: Cashier, front desk

**Therapist**:
A staff member paid by commission on the services they perform. Is either a Regular Therapist or a Licensed Massage Therapist.
_Avoid_: Masseuse, masseur, staff

**Regular Therapist**:
A Therapist who is not DOH-licensed; earns the lower commission rate.
_Avoid_: Normal therapist

**Licensed Massage Therapist (LMT)**:
A Therapist with a DOH Certificate; the only Qualification that earns the higher commission rate. An expired DOH Certificate is flagged, not demoted automatically.
_Avoid_: DOH therapist

**Qualification**:
A Therapist's training level: NC-II holder, DOH-licensed, Nuat Thai trained only, or experience only.

**Certificate**:
A dated credential a Therapist holds (TESDA NC-II or DOH licence), with a number and an expiry date. A Therapist may hold several.
_Avoid_: Cert, licence (alone)

**On-call Therapist**:
A Therapist called in for a single day to handle extra guests, paid their commission at the end of that day rather than through weekly Payroll. The Receptionist can add one directly, always at the Regular rate.
_Avoid_: Extra, reliever

**On-call Difference**:
What a correction made after Day Close leaves between an On-call Therapist's Commission for that day and what they were paid. If more is owed, the desk pays it later from Sales Cash, as pay for that earlier day; if too much was paid, it is shown and never collected.
_Avoid_: Back pay, adjustment

**Reliever**:
The person covering the front desk on a Relief Shift: one of the shop's Therapists, or someone sent by headquarters (an Outside Reliever).
_Avoid_: On-call, substitute, reserve

**Outside Reliever**:
A Reliever who is not on the shop's staff, sent by headquarters; known to the system only by name and PIN, so they can clock in.
_Avoid_: HQ staff, temp

**Relief Shift**:
A Business Day on which a Reliever runs the front desk because the Receptionist is on her Rest Day, absent or on leave. A Therapist on a Relief Shift does no Services that day and is out of the Rotation. Paid at the Minimum Wage Rate with no Government Deductions.
_Avoid_: Cover, relief duty

**Guest**:
A person receiving one or more Services. A returning Guest is known by their Guest Record.
_Avoid_: Customer, client

**Guest Record**:
What the shop keeps about a Guest across visits: name, contact number and address (both optional), and a saved Senior Citizen or PWD ID number, plus their visit history. One person has one record: before a new one is saved under a name or phone already on file, the desk is asked whether it is the same Guest, and the Super Admin merges any saved twice. A Guest's name is kept with each word capitalized, whatever was typed.
_Avoid_: Customer profile, client file

**Visit**:
A Business Day on which a Guest had at least one Booking checked out. Several Services that day are still one Visit; buying a Voucher, a no-show or a cancellation is not a Visit.

**Reject**:
A person the shop did not serve: no Therapist free in time, arrived too late, or refused a Service for safety, e.g. pregnancy or a medical condition. Not a Guest, since no Service happened.
_Avoid_: Turned-away guest, lost customer

**Regular**:
A Guest with at least a set number of Visits in a recent window (by default 3 visits in 90 days), whether Walk-in or Scheduled.
_Avoid_: Suki, loyal customer, VIP

**User Request**:
A sign-up submitted from the login page that the Super Admin must approve (assigning a role) before the person can log in.

## Services and booking

**Service**:
A priced treatment of a fixed duration from the service list, e.g. Swedish Massage (1hr).
_Avoid_: Treatment, package

**Combo**:
A Service made of two treatments sold at a single price (C1–C7), performed and commissioned as one Service by one Therapist.

**Top-up**:
More time on a single Service, asked for when booking or while it is under way, in steps of 30 minutes and as many times as the Guest asks. It stays the same Booking, Therapist, Room and sale and costs no extra Rotation place. Foot and Back Massage, at either length, are topped up at the price the owner sets for their 30 minutes; any other 1-hour Service at half its Regular Price; a 1.5-hour Service with a 30-minute head, back or foot massage at that massage's price. A full extra hour of Foot or Back Massage costs its 1-hour price, not two 30-minute prices. Combos cannot be topped up. Top-up time entered by mistake on a paid Service is removed by the Super Admin under Correct sales (Remove added time), latest steps first.
_Avoid_: Extension, add-on

**Service Change**:
Replacing the Service on a Booking while it is under way or before it is paid. The sale becomes the new Service at its full price and nothing is charged for the old one.
_Avoid_: Upgrade, downgrade

**Therapist Change**:
Another Therapist taking over a Service already under way at the Guest's wish. The clock keeps running, the new Therapist earns the whole Commission, and the replaced Therapist earns nothing for it and keeps their place in the Rotation.
_Avoid_: Reassignment, swap

**Booking**:
A Guest's reservation of a Service with a Therapist, either a Walk-in starting now or Scheduled for a later time.
_Avoid_: Appointment, reservation

**Room**:
A treatment room holding one Guest at a time; the shop's capacity is its 8 Rooms. Rooms 1–7 have a floor bed. The desk always picks a free Room by hand when a Service starts, a Guest's preferred one if they ask, and the Room each Service was done in is kept, e.g. to trace a lost item. A Scheduled Booking has no Room until it starts.
_Avoid_: Station, bed, cubicle

**Flex Room**:
Room 8, set up per Booking as either a floor bed or a foot-massage recliner; in recliner mode it takes only foot-type Services.

**Portable Table**:
A table bed brought into a Room on a Guest's request; equipment, not extra capacity.

**Walk-in**:
A Booking made on arrival, assigned to a Therapist immediately.

**Added Service**:
A Service a Guest asks for partway through their stay, booked as a follow-on Booking in the same Room that starts when the current one ends; by default the same Therapist performs it. The whole stay is checked out and paid together and costs the Therapist one Rotation place. An Added Service paid by mistake is taken out by the Super Admin under Correct sales (Remove service), with any Top-up on it, even on a closed day: it then counts in no sales, Commission or Royalty, and a Rotation place it cost is not given back. Before it is paid, the Receptionist may cancel an Added Service with a reason, even once it is under way; the Guest pays nothing for it, the Therapist earns nothing for it, and the Super Admin sees each one in Needs Attention, in red if it had run more than 15 minutes, until marked Checked. A Guest who changes their mind more than 15 minutes in still pays the whole Service; a cancel after that is only for an Added Service entered by mistake. One the desk forgot to record is added by the Super Admin under Correct sales (Add a service after this), after the last Service of a paid stay, even on a closed day: it is paid and commissioned like one checked out, and changes no Rotation place or Visit.
_Avoid_: Extension (that is a Top-up), upgrade

**Home Service**:
Services given at a customer's house or building instead of at the shop, booked by call or message for a set time: one or more Guests at the same address, each with their own Service and Therapist. It costs twice the Regular Price, Top-ups too, and the customer also pays the Commute. Therapists are busy from when they leave until they return; the Service itself is not timed. What was done can change on the spot (another Service, added, longer or shorter), and checkout, once the Therapists return with the payment, records what was really done. Each Therapist earns their usual Commission on the doubled price less a doubled Owner's Set-aside, and the trip costs each one Rotation place. Senior and PWD Discounts apply; Promos and Vouchers do not. Royalty counts the Regular Price, not the doubled one.
_Avoid_: Home visit, outcall, house call

**Commute**:
What a Home Service customer pays for the Therapists' travel. The desk gives the Therapists Fare Money from Sales Cash when they leave, and they hand it back when they return. Neither counts in Sales, Expenses, Commission or Royalty.
_Avoid_: Transportation fee, delivery fee

**Unpaid Cancellation**:
A Home Service the customer refused to pay for, usually after backing out at the door. It is recorded with what happened; the Therapists still earn their Commission on what was booked, and the customer is tagged so the desk sees a warning when they book again, until the Super Admin clears it.
_Avoid_: Fraud, bad customer

**Requested Therapist**:
The specific Therapist a Guest asks for; takes priority over the Rotation, and still costs that Therapist their Rotation place: they go to the back once done.
_Avoid_: Preferred therapist

**Reserved**:
The mark on a Therapist from 30 minutes before a Scheduled Booking that names them. A Therapist may take another Guest only if that Service is due to end before they become Reserved. Scheduled Bookings naming no Therapist hold nobody.
_Avoid_: On hold, blocked

**Grace Period**:
The 15 minutes after its scheduled time that a Scheduled Booking waits for its Guest before closing by itself as a No-show.

**Rotation**:
The order in which clocked-in Therapists take un-requested Guests, starting by arrival time; a Therapist who finishes a Service goes to the back, whether the Guest asked for them or not. An LMT goes ahead of everyone from clock-in until they finish their first Service, requested or not, and then goes to the back like anyone else.
_Avoid_: Queue, turn list

**DTR (Daily Time Record)**:
A staff member's clock-in and clock-out times for a day; drives Rotation for Therapists and pay for the Receptionist.
_Avoid_: Attendance, timesheet

**Clock-in Screen**:
The screen where Staff tap their name and enter a personal PIN to clock in or out. Reachable on the Front-desk Device without anyone logged in; shows the date and time, whether today is a Holiday, and a birthday greeting on the clock-in.
_Avoid_: Kiosk, time clock

**Front-desk Device**:
The PC at the reception table, marked once by the Super Admin, whose login page offers the Clock-in Screen without logging in; the Receptionist also logs in on it. No other device does.
_Avoid_: Kiosk, terminal

**DTR Review**:
The Super Admin's check of every DTR entry added by hand, corrected, ended by an Auto Clock-out, or still missing its clock-out, regardless of date. An entry is Reviewed once they tick it or correct it themselves; after that the Receptionist can no longer change it.
_Avoid_: DTR audit, approval

**Auto Clock-out**:
Clocking out Staff who are still clocked in without them punching out: at Day Close, everyone still in, at the close time; at 6:00am, anyone still in, at that Business Day's Day Close time, or 11:00pm if it was never closed. Each one goes on DTR Review.
_Avoid_: Forced clock-out

**Late Entry**:
A Walk-in the Receptionist records after it started, or even after it finished, because Therapists served the Guest before she arrived. It keeps its real times, counts in Rotation by them, and is marked as entered late.
_Avoid_: Backdated booking, paper entry

**Go-live**:
The first Business Day recorded in the system as real Sales, Monday 2026-11-02. Everything before it exists only as Daily Summaries and opening balances.

**Catch-up Day**:
A Business Day from 2026-11-02 to 2026-11-08, run on paper and entered afterwards by the Super Admin from those records as real Sales, DTR and Expenses, with no Guest Records. A Sale may carry the Guest's name from the paper record, which links a Guest's several Services that day. The Front Desk went live the day after, 2026-11-09.
_Avoid_: Backfill (that is Daily Summaries)

**Business Day**:
The span from opening (2:00pm) until that day's Day Close, even past midnight; all sales and DTR belong to it. Activity before 6:00am counts toward the previous day.
_Avoid_: Calendar day

**Daily Summary**:
One day's totals from before Go-live, kept as a record of its own rather than as Sales. It has no Guests, Bookings or Service detail, and a day with real Sales cannot have one.
_Avoid_: Historical sale, imported sale, legacy data

**Early Close**:
Closing the shop before 11:00pm, recorded with a reason; time lost to an Early Close is not Undertime.

**Day Close**:
The end-of-day count reconciling expected against actual Cash and GCash, after which that day's sales are locked and everyone still clocked in gets an Auto Clock-out; only the Super Admin can reopen it. Logging out does not require it, so a Reliever can finish a day the Receptionist started.
_Avoid_: End of day, Z-reading

## Money in

**Regular Price**:
A Service's list price before any Discount.

**Owner's Set-aside**:
A fixed amount of the Regular Price of Aromatherapy, Hot Oil and Hot Stone Massage (₱50 at present) that is the owner's before Commission is worked out. It stays in Sales and Sales Cash, but not in Royalty Gross Sales: it is the owner's, not the franchise's. Combos have none.
_Avoid_: Oil, oil fee, add-on

**Discount**:
A reduction in what the Guest pays, always absorbed by the shop. At most one per Service, chosen at checkout; the best applicable Promo is offered first.

**Statutory Discount**:
The 20% Senior Citizen or PWD Discount, which requires the Guest's ID number.
_Avoid_: SC/PWD promo

**Promo**:
A time-boxed Discount defined by Service, time-of-day window, days of the week and validity dates. Happy Hours was the first. A Service starting within the window gets it on that Service and on one more full hour of Top-ups, however late that hour runs; a half hour, or time past that, pays full price. Once a Sale has used it, its Service, percentage, hours, days of the week and first day are fixed, and so is its last day once the run is over; a corrected Sale keeps it as sold while it still qualifies.

**Promo Run**:
One stretch of dates a Promo ran. Running it again makes a new Promo Run with its own dates, so each one's results stay apart.
_Avoid_: Campaign, re-opening a Promo

**Normal Day**:
What a Promo Run is compared with: the average of the same weekdays in the 4 weeks before it, leaving out Holidays and days another Promo ran. A run was worth it when the extra Guests over a Normal Day brought in more, after Commission, than its Discounts cost, and the change is bigger than the shop's usual ups and downs.
_Avoid_: Baseline, regular day

**Happy Hours**:
The Promo giving 10% off Swedish Massage (1hr) when the Service starts within its hours, the end time included (a 6:00pm start counts when it runs to 6:00pm), on the dates and days of the week set under Settings. Its first Promo Run ended 2026-11-30. A 2-hour Swedish started in its hours gets 10% off both hours; 1.5 hours gets it on the first hour only, and a third hour pays full price.

**Voucher**:
A serial-numbered, non-expiring prepaid entitlement to one specific Service, redeemable once by whoever presents the serial, only at this branch. Sold at that Service's Regular Price to a buyer, who is a Guest with a Guest Record. The Receptionist only sells serials she has Received through a Voucher Endorsement, picking each one herself.
_Avoid_: Gift certificate, GC

**Standard Voucher**:
A Voucher on a card with no Service printed on it. The Service or combo is chosen when it is sold, at that Service's Regular Price, and cannot change after. It earns no free Vouchers, however many are bought. In every other way it is a Voucher.
_Avoid_: Generic voucher, blank card, open voucher

**Voucher Serial**:
The number printed on a Voucher card: branch code, Service code and a 4-digit counter, e.g. NTL-SM-0271 (Nuat Thai Lawaan, Swedish Massage, card 271). The Service code fixes which Service the card is for; a Standard Voucher's code, e.g. NTL-GV, names none.
_Avoid_: Voucher number, code

**Voucher Endorsement**:
The Super Admin handing a printed range of Voucher cards for one Service to the shop, e.g. NTL-SM-0271 to 0320. Received by the Receptionist like a Turnover.
_Avoid_: Voucher turnover, issuance

**Redemption**:
Using a Voucher for its exact Service, which marks its serial used; no upgrades or paying a difference.

**Used Before Go-live**:
A Voucher sold and used before Go-live, marked so by the Super Admin. It has no sale, no Commission and no FOC behind it, and it can no longer be redeemed.
_Avoid_: Old redemption

**Voucher Bundle**:
Vouchers bought together for the same Service, where every five paid earn one free (5+1). Not for Standard Vouchers. The free ones are whichever of the Bundle's Vouchers are redeemed last, not a particular serial.

**FOC (Free of Charge)**:
A Service the Guest pays nothing for at the time of service. Is either a Prepaid FOC or a Real FOC.

**Prepaid FOC**:
An FOC paid for earlier, i.e. redemption of a purchased Voucher.

**Real FOC**:
An FOC nobody paid for: the last Redemption(s) of a Voucher Bundle, or a Complimentary Service.

**Complimentary Service**:
A Real FOC granted only by the Super Admin, with a reason.
_Avoid_: Comp, freebie

**Payment Method**:
How money is received: Cash or GCash. It says nothing of who paid: when a companion pays for several Guests with one GCash transfer, each Sale is GCash with that same reference. A method entered wrongly is put right by the Super Admin under Correct sales (Correct payment method), even on a closed day.
_Avoid_: Paid by companion (as a method)

**Royalty Gross Sales**:
For a calendar month: money received for Services after Discounts, less the Owner's Set-aside (never more than a Service paid). Vouchers sold are not counted, and Voucher redemptions and Real FOCs add nothing. The franchisor gets it day by day with each Royalty.

**Royalty**:
The monthly fee owed to the franchisor, 3% of Royalty Gross Sales.

## Money out

**Commission**:
A Therapist's share of the Regular Price, less any Owner's Set-aside, of each Service they perform (including FOCs and whatever the Guest was discounted): Regular 30% / LMT 40%, or 50% / 60% on a Holiday.

**Holiday**:
A date the Super Admin flags as raising Therapist Commission rates (and triggering Receptionist holiday premium). It is either a Regular Holiday or a Special Holiday.

**Special Holiday**:
A Holiday of the lesser kind: worked, it pays a smaller premium than a Regular Holiday; not worked, it pays nothing.
_Avoid_: Special Day

**Pay Week**:
Monday through Sunday for Therapists, Sunday through Saturday for the Receptionist. Its Payroll is released the following week.

**Payroll**:
The weekly computation of each staff member's pay for one Pay Week, net of Government Deductions and Cash Advance repayment.

**Release**:
Handing a staff member the net pay of an approved Payroll, all at once or in parts as Sales Cash allows (some today, the rest tomorrow). Each part paid from the shop's cash leaves Sales Cash that day. The Payroll is fully released once the parts reach its net pay; until then it is part released ("Partly paid" on Cash), with the rest still to be released. The Receptionist records taking their own pay from Sales Cash, in full or in part, once it is approved; anyone else's is recorded by whoever hands it over.
_Avoid_: Payout (that is the refund's payout date), disbursement

**Payslip**:
One staff member's Payroll as they see it: coverage (their Pay Week), what was earned and what was deducted, line by line. The Receptionist sees theirs once approved, marked Not yet released, Partly released or Released, with their Cash Advance history.

**Past Payslip**:
A Receptionist's Payslip from before Go-live, kept exactly as it was paid and never recomputed. It is a record to read, not a Payroll.
_Avoid_: Old payslip, imported payroll

**Pay Breakdown**:
The Super Admin's table of everyone's Payroll for one Pay Week, every earning and deduction in its own column, with the same lines as the Payslips.
_Avoid_: Payroll summary, register

**Adjustment**:
A labelled amount, added or taken off, that the Super Admin puts on a Payroll with a reason, e.g. a correction for an earlier week. Not part of basic pay for 13th Month Pay.
_Avoid_: Bonus

**Paper Payslip**:
A blank printed form for writing a Therapist's or the Receptionist's Payslip by hand when the system can't be used; each has its own layout.

**Minimum Wage Rate**:
The current daily minimum wage in Cebu, set by the Super Admin; what a Reliever earns for a Relief Shift, and what the Minimum Wage What-if compares with. Separate from the Receptionist's own daily rate, which is usually higher.

**Minimum Wage What-if**:
A calculation of what it would cost to pay each Therapist at least the Minimum Wage Rate for every day worked, by adding to the days whose Commission falls short. Days above it are untouched and do not make up for slow ones. It changes no pay.
_Avoid_: Top-up alone for the amount added (a Top-up is more time on a Service)

**Government Deductions**:
The employee share of SSS, PhilHealth (PHIC) and Pag-IBIG withheld each Pay Week: each month's share split evenly over the Pay Weeks ending in that month, so a month withholds exactly what is remitted for it. The shop remits the full amount every month whether or not it was withheld. Pag-IBIG is always on the maximum fund salary, whatever the contribution bracket.

**Government Deduction Refund**:
A one-time correction for Government Deductions taken at a flat weekly amount before the monthly split, from January to the end of November 2026 (2025 is closed): what each staff member was charged (taken or deferred) less their true employee share for the months the shop remitted. A Therapist's is paid with the Year-end Bonus, which takes off everything they owe in Deferred Deductions and adds the refund, broken down by agency, so nothing goes on a weekly Payroll. The Receptionist's was paid on one Payroll as its own line. Never below zero.
_Avoid_: Over-deduction refund, reimbursement

**Not Enrolled**:
A Therapist marked as having no government contributions: no Government Deductions, no Employer Contributions, and no missing-ID alert. The mark stays visible on their Staff record.
_Avoid_: Exempt

**Deferred Deductions**:
Government Deductions a Therapist still owes the shop, week by week: what would have left less than the Take-home Floor, and every week away with no work. They come off the last working week's pay or the Year-end Bonus, whichever comes first, or sooner if the Therapist asks. Every Payslip shows the weeks and the total.
_Avoid_: Carry-over, double deduction, missing deductions

**Take-home Floor**:
The least a Therapist should take home from a Payroll; Government Deductions stop there and the rest becomes Deferred Deductions. Set by the Super Admin, who alone can override it on a single Payroll, for example when the Therapist agrees to have the week taken anyway.

**Cash Advance (CA)**:
Money given to a Therapist or the Receptionist ahead of Payroll, which that Payroll takes back in full. Only what they have earned can be advanced: up to the net pay of last week's Payroll (their own Pay Week) once it is generated and while it is still a draft. None can be given before it is generated, or from its approval until the next week's Payroll is generated; while an approved Payroll is not fully released, that money goes out as a Release instead. So no balance runs on from week to week (ADR 0012).
_Avoid_: Vale, loan

**CA Repayment**:
What a Receptionist's Payroll takes toward a Cash Advance balance left from before ADR 0012 (an opening balance or older advances): a standing amount the Super Admin sets (usually ₱500), changeable for any single Payroll, never more than that balance and never less than the advances taken against that week, which come off in full.
_Avoid_: Amortization, installment

**Overtime**:
Receptionist time worked after 11:00pm, paid at a premium without needing approval.

**Undertime**:
Receptionist time missing from the 2:00–11:00pm shift (late arrival or early leave), deducted per minute; excludes Early Close.

**Rest Day**:
The Receptionist's weekly day off (Sunday); working it earns a Rest Day premium.

**Leave Request**:
One day off that the Receptionist files, as Service Incentive Leave, Sick Leave or Unpaid Leave, with a reason. The Super Admin approves or declines it; the Receptionist can withdraw it until then. Not filed for a Rest Day.
_Avoid_: Leaving (that is a Staff member's last day)

**Paid Leave**:
Service Incentive Leave or Sick Leave: a day off paid at the Receptionist's daily rate. Both need one year of service, counted from the hire date whatever the role. Service Incentive Leave starts on 2026-12-14 and Sick Leave in 2027.

**Service Incentive Leave**:
5 days of Paid Leave each calendar year for planned time off, filed at least a day ahead. It can be used for illness when no Sick Leave is left. What is not taken becomes Unused Leave.
_Avoid_: Vacation leave

**Sick Leave**:
5 days of Paid Leave each calendar year for illness, separate from Service Incentive Leave and filed within 2 days of returning to work; filed later, the day is unpaid. Never turned into cash.

**Unpaid Leave**:
An approved planned day off without pay, filed only when there is no Service Incentive Leave to use. A day missed with no leave filed in time is simply not paid, and is not a Leave Request.

**Unused Leave**:
Service Incentive Leave earned and not taken, paid in cash after the year ends, or on Leaving or a Role change away from Receptionist, pro-rated for the part of the year held after one year of service. Put on a Payroll as an Adjustment, so not part of 13th Month Pay.
_Avoid_: Leave conversion, SIL pay

**Year-end Bonus**:
A Therapist's discretionary December payment: their total Commission since last year's cut-off times a percentage chosen by the Super Admin, less any Deferred Deductions, plus their Government Deduction Refund in 2026. Its printout says in plain words why each is there. The Receptionist gets 13th Month Pay instead.
_Avoid_: Therapist 13th month

**Bonus year**:
The span one Year-end Bonus pays for, named by the year it is paid in: from the day after the previous year's cut-off to this year's cut-off, the end of the last finished Therapist Pay Week when the bonus is worked out. Bonus year 2026 is paid in December 2026. Deferred Deductions belong to the bonus year their week falls in, so a week after the cut-off is owed toward next year's bonus.
_Avoid_: Bonus period, fiscal year

**13th Month Pay**:
The Receptionist's statutory December payment, for the calendar year. Written this way everywhere.
_Avoid_: December pay (for the Receptionist's own payment), 13th-month pay

**Cash-out**:
Cash taken out during the day for a recorded purpose: Petty cash (from the Petty Cash Fund), Laundry (from Sales Cash), a Cash Advance, On-call pay, an Outside Reliever's Relief pay or a GCash Tip. Petty cash and Laundry are also Expenses.
_Avoid_: Petty cash withdrawal

**GCash Tip**:
A tip a Guest sent to the shop by GCash and the desk gave to the Therapist in cash from Sales Cash, recorded with the Therapist and the GCash reference. It lowers the day's expected Cash and raises its expected GCash by the same amount. It is the Guest's money, so it is never a Sale, an Expense or Commission. A tip given in cash is not recorded.
_Avoid_: Handover, petty cash (for a tip)

**Laundry**:
Washing the shop's linen, done by an outside launderer almost every day and paid once a week from Sales Cash. The Receptionist records the payment as a Laundry Breakdown, never as a single amount.

**Laundry Breakdown**:
The days a Laundry payment covers, each with the amount due for that day; the payment is their total. Laundry paid before the breakdown existed, or entered by the Super Admin as an Expense, has a single amount.
_Avoid_: Laundry bill, laundry total

**Petty Cash Fund**:
A fixed ₱800 kept at the shop, apart from Sales Cash, for small buys (rice, ballpens, paper, tape, phone load).

**Petty Cash Top-up**:
Moving Sales Cash into the Petty Cash Fund to bring it back to ₱800, any day the fund is below ₱800 (the Front Desk offers it in amber until it is done), and at the latest on Saturday, with Payroll and Laundry, before the Cash Handover.
_Avoid_: Replenishment

**Sales Cash**:
Cash from sales held at the shop, often for several days, from which the Receptionist pays Payroll, Laundry and Petty Cash Top-ups.
_Avoid_: Cash on hand, drawer

**Vault Code**:
The code that opens the shop's small vault, for a shop that has one. The Super Admin sets it; only they and the Receptionist may see it, never a Reliever. Each look is recorded.
_Avoid_: Vault password, keyword

**Cash Handover**:
The Receptionist giving the Super Admin all Sales Cash, or a Reliever doing so at the end of every Relief Shift. Wednesday-to-Friday sales are held for Payroll, Laundry and the Petty Cash Top-up, so the Receptionist never hands over on Thursday or Friday unless asked; on Saturday she hands over once last week's Payroll is released, Laundry is paid and the Petty Cash Fund is back at ₱800; from Sunday to Wednesday she hands over whatever Sales Cash is in the shop, as often as it builds up. It is complete only when the Super Admin confirms receipt, naming who received it if not them. One recorded by mistake can be removed until it is confirmed: by anyone at the desk while its Business Day is open, and only by the Super Admin, with a reason, once that day is closed.
_Avoid_: Turnover (that is for Items), remittance

**Employer Contributions**:
The shop's own share of SSS, PhilHealth and Pag-IBIG, derived from each staff member's contribution bracket; an Expense. On-call Therapists have none.

**Percentage Tax**:
The 3% quarterly tax on gross sales the shop owes as a non-VAT business, filed on BIR Form 2551Q. Expenses do not reduce it.
_Avoid_: 2551Q (that is the form), VAT

**Income Statement**:
Revenue less every cost for a month, quarter or year, showing whether the shop made a profit. Pay is a cost when it is earned, whichever money it is later paid with: Commission, the Receptionist's pay, Relief pay and Adjustments.
_Avoid_: Financial statement, P&L

**Expense**:
Money the shop spends, under a category (laundry, utilities, BIR, bookkeeping, supplies, etc.).

## Inventory

**Item**:
Something the shop stocks, with a unit of measure and an Item Kind, e.g. massage oil (gal), bath towel (pc).

**Item Kind**:
Whether an Item is a Consumable, a Reusable Supply or Equipment.

**Consumable**:
An Item used up in service or daily running: oil, alcohol, tissue, rice.
_Avoid_: Disposable

**Reusable Supply**:
An Item used again and again until it breaks or wears out: baskets, sprayers, oil containers, drinking glasses, spa shorts, towels, bed sheets, herbal balls, hot stones, ventosa glasses.
_Avoid_: Disposable, asset

**Equipment**:
A large, durable Item such as an aircon, bed or recliner, tracked by count only.
_Avoid_: Fixed asset

**Storage**:
The Super Admin's own stock, where every purchase lands first; the Shop is sent only what it needs.

**Low**:
An Item whose quantity in Storage has fallen to the level set for it, so it is time to buy more. Shop Stock is never Low; the shop asks with a Take-out Request.

**Shop Stock**:
The quantity of a Reusable Supply or Equipment physically at the shop: its Opening Count plus Turnovers that have been Received, less Discards and Returns. Consumables have none, since they count as used once Received.

**Opening Count**:
The quantity of each Item found at the Shop or in Storage when the system started tracking it, recorded by the Super Admin (by hand or from an uploaded file) with no Turnover, Receiving or Expense. A later Opening Count of the same Item and place replaces it.
_Avoid_: Initial stock, beginning inventory

**Stock-in**:
The Super Admin recording a purchase of an Item into Storage from a Vendor, at a price and date. Counted as an Expense when bought.

**Use**:
A Consumable leaving stock for service or daily running. It happens by itself when the shop Receives the Consumable; nobody records it separately.
_Avoid_: Stock-out, withdrawal, issue

**Discard**:
Removing a Reusable Supply or Equipment from Shop Stock because it broke, wore out or was lost, with that reason.
_Avoid_: Write-off, disposal

**Return**:
The Receptionist sending a Reusable Supply or Equipment from the shop back to Storage, with a quantity and reason, e.g. uniforms that don't fit. It is on the way back until the Super Admin confirms how many arrived; only then does Storage go up.
_Avoid_: Turnover (that goes to the shop), Discard (that is for broken, worn-out or lost Items)

**Turnover**:
The Super Admin sending a quantity of an Item from Storage to the Shop, with or without a Take-out Request. It sits on the Receptionist's For Receiving list until Received; any shortfall stays counted in Storage and is flagged for the Super Admin.
_Avoid_: Handover (that is for cash), delivery

**Receiving**:
The Receptionist confirming a Turnover arrived, with the date and any shortfall; only then does Shop Stock go up, or a Consumable count as used.
_Avoid_: Accepting

**Take-out Request**:
The Receptionist asking the Super Admin for an Item the shop needs, flagged running low or out of stock. Fulfilled by a Turnover from Storage, buying first if Storage has none.
_Avoid_: Restock request, purchase request, stock alert

**Purchase Order**:
The Super Admin's plan to buy Items from a Vendor, received later into Storage as one or more Stock-ins.

**Vendor**:
Someone outside the shop it buys Items from or calls for a service: a supplier, aircon repair, the launderer, the franchisor. Only those marked as selling Items are offered when recording a purchase.
_Avoid_: Supplier (alone), contractor

## Contacts

**Phonebook**:
The one place to look up a number: Guests, Vendors & services, Government, and active Staff. The first two are the same Guest Records and Vendors used elsewhere, never copies. Everyone who logs in may add and edit; only the Super Admin deletes. Under Staff, the Receptionist and the Super Admin may correct a staff member's address, contact number and Emergency Contact, changing the Staff record itself; the staff member's name is changed only in Settings → Staff, and the Reliever Login only reads.
_Avoid_: Directory, customers list

**Agency**:
A government office or utility the shop may need to call, with what to call it for. Not checked yet until someone has called and found its numbers right, and again when they change.
_Avoid_: Government vendor
