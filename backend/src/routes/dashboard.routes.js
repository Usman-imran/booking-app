import { Router } from 'express';
import asyncHandler from '../utils/asyncHandler.js';
import authenticate from '../middleware/authenticate.js';
import { getCurrentPeriod, getSalesSummary } from '../models/report.js';
import { getMonthProgress } from '../models/target.js';
import { countOrdersByStatus, listOrders, toPublicOrder } from '../models/order.js';
import { getCollections, getReceivablesSummary } from '../models/ledger.js';
import { listVisits } from '../models/visit.js';
import { APP_TIMEZONE } from '../utils/plan.js';
import pool from '../config/db.js';

const router = Router();

router.use(authenticate);

const RECENT_ORDER_LIMIT = 8;

// GET /api/dashboard — the operational overview of PROJECT_SPEC.md §3.
//
// This endpoint computes NOTHING of its own. Every figure is assembled from
// the modules that already own it:
//
//   * today's and this month's sales  -> models/report.js
//   * target / achieved / remaining / % -> models/target.js
//   * draft count and recent orders   -> models/order.js
//
// That is the point. §34 requires the Dashboard, Sales Reports and Targets
// to agree exactly and forbids a separate formula per screen, so the
// Dashboard deliberately has no sales arithmetic to get wrong: drafts and
// cancelled orders are excluded, bonus quantities are worth nothing and
// line discounts are already deducted, because that is what those modules
// do — not because this file repeats the rules.
//
// "Today" and "this month" come from the database's own clock, the same
// reference the sale dates and the daily order-number sequence use, so the
// Dashboard can't disagree with a report about which day it is.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const period = await getCurrentPeriod();
    // The owner sees the whole workspace. A team member sees their own
    // orders and sales - but the TEAM's target and the shops' balances,
    // which belong to the business rather than to one booker.
    const ownerId = req.ownerId;
    const bookerId = req.isOwner ? undefined : req.user.id;
    const scope = { ownerId, bookerId: bookerId ?? null };
    const monthStart = `${period.year}-${String(period.month).padStart(2, '0')}-01`;
    // The booker's route for today, by the business's calendar.
    const { rows: dayRows } = await pool.query('SELECT (now() AT TIME ZONE $1)::date::text AS day', [APP_TIMEZONE]);

    const [today, monthProgress, mySales, draftOrders, recent, receivables, collectedToday, collectedMonth, route] =
      await Promise.all([
        getSalesSummary({ ownerId, bookerId, dateFrom: period.date, dateTo: period.date }),
        // Carries the month's sales AND its target in one pass — the same
        // numbers the Targets page shows for this month.
        getMonthProgress({ ownerId, year: period.year, month: period.month, includeCompanies: false }),
        // A member's own month; the owner's is the overall figure above.
        bookerId ? getSalesSummary({ ownerId, bookerId, dateFrom: monthStart, dateTo: period.date }) : null,
        countOrdersByStatus(scope, ['draft']),
        // Drafts are excluded: they aren't orders yet, and they have their own
        // count above and their own page.
        listOrders(scope, { statuses: ['submitted', 'cancelled'], page: 1, limit: RECENT_ORDER_LIMIT }),
        getReceivablesSummary(ownerId),
        getCollections({ ownerId, receivedBy: bookerId, dateFrom: period.date, dateTo: period.date }),
        getCollections({ ownerId, receivedBy: bookerId, dateFrom: monthStart, dateTo: period.date }),
        listVisits({ ownerId, bookerId: req.user.id, date: dayRows[0].day }),
      ]);

    res.json({
      date: period.date,
      year: period.year,
      month: period.month,
      today: {
        orders: today.orders,
        sales: today.sales,
      },
      monthly: mySales
        ? { orders: mySales.orders, sales: mySales.sales }
        : { orders: monthProgress.overall.orders, sales: monthProgress.overall.achieved },
      target: {
        id: monthProgress.overall.id,
        targetAmount: monthProgress.overall.targetAmount,
        achieved: monthProgress.overall.achieved,
        remaining: monthProgress.overall.remaining,
        achievementPercent: monthProgress.overall.achievementPercent,
        status: monthProgress.overall.status,
      },
      draftOrders,
      recentOrders: recent.rows.map(toPublicOrder),
      // What the shops owe (the whole business), and what was collected
      // (by this booker, for a member).
      receivables,
      collections: { today: collectedToday, month: collectedMonth },
      // Today's route at a glance; the Route screen has the detail.
      route: {
        date: dayRows[0].day,
        planned: route.length,
        visited: route.filter((visit) => visit.status === 'visited').length,
        skipped: route.filter((visit) => visit.status === 'skipped').length,
      },
      role: req.isOwner ? 'owner' : 'member',
    });
  })
);

export default router;
