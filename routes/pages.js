const express = require('express');
const router = express.Router();

router.get('/', (req, res) => {
    res.render('index', { title: 'Gallery' });
});

router.get('/video', (req, res) => {
    res.render('video-new', { title: 'Video Player' });
});

router.get('/image', (req, res) => {
    res.render('image-new', { title: 'Image Viewer' });
});

router.get('/control', (req, res) => {
    res.render('control', { title: 'Control Panel' });
});

module.exports = router;