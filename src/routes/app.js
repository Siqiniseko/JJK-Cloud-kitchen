'use strict';
const express = require('express');
const multer = require('multer');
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

  // One food photo per request, kept in memory until it is checked and stored (3 MB max).
  const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 8, fieldSize: 4096 } }).single('photo');
  const receivePhoto = (req, res, next) => photoUpload(req, res, (err) => {
    if (!err) return next();
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    return res.status(400).json({ error: tooBig ? 'The photo must be 3 MB or smaller.' : 'The photo could not be uploaded. Choose one JPG, PNG or WebP image.', fieldErrors: { photo: tooBig ? 'Too large.' : 'Invalid upload.' } });
  });

  // Public catalogue
  r.get('/catalog/areas', ok(async () => ({ areas: await service.serviceAreas() })));
  r.get('/catalog/menu', ok(async (_u, req) => service.menuForArea(req.query.area, req.query.kitchen)));
  // Kitchens nearest to a position the visitor shared (it is not stored).
  r.get('/catalog/nearby', ok(async (_u, req) => service.nearbyKitchens(req.query.lat, req.query.lng)));
  // Address lookups (OpenStreetMap) for signed-in users: kitchen addresses and delivery addresses.
  r.get('/geo/search', authed, ok(async (_u, req) => service.searchPlaces(req.query.q)));
  r.get('/geo/reverse', authed, ok(async (_u, req) => service.placeAt(req.query.lat, req.query.lng)));
  // Food photos are public, like the menu. Served through the server so the storage bucket stays private.
  r.get('/catalog/photos/:kitchenId/:itemId', async (req, res) => {
    try {
      const photo = await service.getItemPhoto(req.params.kitchenId, req.params.itemId);
      if (!photo) return res.status(404).json({ error: 'Photo not found.' });
      res.set({ 'Content-Type': photo.mimeType, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.send(photo.buffer);
    } catch (err) {
      console.error('Photo error:', err instanceof Error ? err.message : 'Unknown error');
      return res.status(500).json({ error: 'Unable to load the photo.' });
    }
  });

  r.get('/catalog/banners/:kitchenId', async (req, res) => {
  try {
    const banner = await service.getKitchenBanner(req.params.kitchenId);
    if (!banner) return res.status(404).json({ error: 'Banner not found.' });
    res.set({ 'Content-Type': banner.mimeType, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    return res.send(banner.buffer);
  } catch (err) {
    console.error('Banner error:', err instanceof Error ? err.message : 'Unknown error');
    return res.status(500).json({ error: 'Unable to load the banner.' });
  }
});

  // Menu management (operations)
  r.get('/menu', authed, ok((u) => service.staffMenu(u)));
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
  // A kitchen's own products (name, category, price, photo). The photo comes in the same form.
  r.post('/kitchens/:id/products', mutate, receivePhoto, ok((u, req) => service.createProduct(u, req.params.id, req.body, req.file), 201));
  r.patch('/kitchens/:id/products/:itemId', mutate, ok((u, req) => service.updateProduct(u, req.params.id, req.params.itemId, req.body)));
  r.delete('/kitchens/:id/products/:itemId', mutate, ok((u, req) => service.deleteProduct(u, req.params.id, req.params.itemId)));
  r.put('/kitchens/:id/menu/:itemId', mutate, ok((u, req) => service.setItemAvailability(u, req.params.id, req.params.itemId, req.body)));
  r.put('/kitchens/:id/menu/:itemId/photo', mutate, receivePhoto, ok((u, req) => service.setItemPhoto(u, req.params.id, req.params.itemId, req.file)));
  r.delete('/kitchens/:id/menu/:itemId/photo', mutate, ok((u, req) => service.removeItemPhoto(u, req.params.id, req.params.itemId)));
  r.put('/kitchens/:id/banner', mutate, receivePhoto, ok((u, req) => service.setKitchenBanner(u, req.params.id, req.file)));
  r.delete('/kitchens/:id/banner', mutate, ok((u, req) => service.removeKitchenBanner(u, req.params.id)));
  r.post('/kitchens/:id/staff', mutate, ok((u, req) => service.addStaff(u, req.params.id, req.body)));
  r.post('/kitchens/:id/staff-accounts', mutate, ok((u, req) => service.createStaffAccount(u, req.params.id, req.body), 201));
  r.delete('/kitchens/:id/staff/:userId', mutate, ok((u, req) => service.removeStaff(u, req.params.id, req.params.userId)));

  // Customer profile (contact and delivery details)
  r.get('/me/profile', authed, ok((u) => service.getProfile(u)));
  r.put('/me/profile', mutate, ok((u, req) => service.updateProfile(u, req.body)));

  // Dashboards, reports, feedback, operators
  r.get('/dashboard', authed, ok((u) => service.dashboard(u)));
  r.get('/reports', authed, ok((u, req) => service.reports(u, req.query)));
  r.get('/feedback', authed, ok(async (u) => ({ feedback: await service.listFeedback(u) })));
  r.get('/operators', authed, ok(async (u) => ({ operators: await service.listOperators(u) })));
  r.get('/quality-exceptions', authed, ok((u) => service.qualityExceptions(u)));

  return r;
}

module.exports = { createAppRouter };
