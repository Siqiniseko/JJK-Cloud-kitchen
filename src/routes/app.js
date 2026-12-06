'use strict';
const express = require('express');
const { AppError } = require('../services/ordering');

/**
 * Core REST API: catalogue, menu, orders, payments (sandbox), quality, fulfilment,
 * kitchens, profile, dashboards and reports. Authorisation is enforced in the service.
 */
function createAppRouter({ service, requireAuth, verifyCsrf }) {
  const r = express.Router();

  const ok = (fn, successStatus = 200) => async (req, res) => {
    try {
      const result = await fn(req.authSession ? req.authSession.user : null, req);
      res.status(successStatus).json(result);
    } catch (err) {
      if (err instanceof AppError) {
        return res.status(err.status).json({ error: err.message, fieldErrors: err.fieldErrors });
      }
      console.error('API error:', err instanceof Error ? err.message : 'Unknown error');
      return res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  };
  const authed = [requireAuth];
  const mutate = [verifyCsrf, requireAuth];

  // Public catalogue
  r.get('/catalog/areas', ok(async () => ({ areas: await service.serviceAreas() })));
  r.get('/catalog/menu', ok(async (_u, req) => service.menuForArea(req.query.area)));

  // Menu administration (operations)
  r.get('/menu', authed, ok((u) => service.adminMenu(u)));
  r.post('/menu/categories', mutate, ok((u, req) => service.saveCategory(u, null, req.body), 201));
  r.patch('/menu/categories/:id', mutate, ok((u, req) => service.saveCategory(u, req.params.id, req.body)));
  r.post('/menu/items', mutate, ok((u, req) => service.saveMenuItem(u, null, req.body), 201));
  r.patch('/menu/items/:id', mutate, ok((u, req) => service.saveMenuItem(u, req.params.id, req.body)));

  // Orders
  r.get('/orders', authed, ok(async (u, req) => ({ orders: await service.listOrders(u, req.query) })));
  r.post('/orders', mutate, ok(async (u, req) => ({ order: await service.createOrder(u, req.body) }), 201));
  r.get('/orders/:id', authed, ok(async (u, req) => ({ order: await service.getOrder(u, req.params.id) })));
  r.post('/orders/:id/payment', mutate, ok(async (u, req) => ({ order: await service.payOrder(u, req.params.id, req.body) })));
  r.post('/orders/:id/status', mutate, ok(async (u, req) => ({ order: await service.transition(u, req.params.id, req.body) })));
  r.post('/orders/:id/quality-checks', mutate, ok(async (u, req) => ({ order: await service.qualityCheck(u, req.params.id, req.body) })));
  r.post('/orders/:id/assignment', mutate, ok(async (u, req) => ({ order: await service.assignDelivery(u, req.params.id, req.body) })));
  r.get('/orders/:id/eligible-kitchens', authed, ok(async (u, req) => ({ kitchens: await service.eligibleKitchensForOrder(u, req.params.id) })));
  r.post('/orders/:id/reassign', mutate, ok(async (u, req) => ({ order: await service.reassign(u, req.params.id, req.body) })));
  r.post('/orders/:id/feedback', mutate, ok(async (u, req) => ({ order: await service.addFeedback(u, req.params.id, req.body) })));

  // Kitchens (manager self-service; ops see all)
  r.get('/kitchens/mine', authed, ok(async (u) => ({ kitchens: await service.myKitchens(u) })));
  r.patch('/kitchens/:id', mutate, ok((u, req) => service.updateKitchen(u, req.params.id, req.body)));
  r.put('/kitchens/:id/menu/:itemId', mutate, ok((u, req) => service.setItemAvailability(u, req.params.id, req.params.itemId, req.body)));
  r.post('/kitchens/:id/staff', mutate, ok((u, req) => service.addStaff(u, req.params.id, req.body)));
  r.delete('/kitchens/:id/staff/:userId', mutate, ok((u, req) => service.removeStaff(u, req.params.id, req.params.userId)));

  // Customer profile (contact and delivery details)
  r.get('/me/profile', authed, ok((u) => service.getProfile(u)));
  r.put('/me/profile', mutate, ok((u, req) => service.updateProfile(u, req.body)));

  // Dashboards, reports, feedback, operators
  r.get('/dashboard', authed, ok((u) => service.dashboard(u)));
  r.get('/reports', authed, ok((u, req) => service.reports(u, req.query)));
  r.get('/feedback', authed, ok(async (u) => ({ feedback: await service.listFeedback(u) })));
  r.get('/operators', authed, ok(async (u) => ({ operators: await service.listOperators(u) })));

  return r;
}

module.exports = { createAppRouter };
