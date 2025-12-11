// Theme management
function initTheme() {
  const savedTheme = localStorage.getItem('theme') || 'dark';
  document.body.setAttribute('data-theme', savedTheme);
  updateThemeButton(savedTheme);
}

function toggleTheme() {
  const currentTheme = document.body.getAttribute('data-theme');
  const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
  document.body.setAttribute('data-theme', newTheme);
  localStorage.setItem('theme', newTheme);
  updateThemeButton(newTheme);
}

function updateThemeButton(theme) {
  const button = document.getElementById('themeToggle');
  if (theme === 'dark') {
    button.innerHTML = '🌙 Dark';
  } else {
    button.innerHTML = '☀️ Light';
  }
}

// Helper function for adding tags
function addTag(tag) {
  const input = document.getElementById('searchInput');
  if (!input.value.includes(tag)) {
    input.value = (input.value + ' ' + tag).trim();
  }
}

// Function to open video page
function openVideoPage(postUrl, postId) {
  // Store current search state for back navigation
  const searchState = {
    tags: document.getElementById('searchInput').value,
    mediaFilter: document.getElementById('mediaFilter').value,
    limit: document.getElementById('limitSelect').value,
    page: window.gallery ? window.gallery.page : 1,
    token: window.gallery ? window.gallery.currentToken : null
  };
  localStorage.setItem('galleryState', JSON.stringify(searchState));
  
  // Navigate to video page with both URL and ID
  const postUrl_base64 = btoa(postUrl);
  const videoPage = window.open(`/video?id=${postUrl_base64}&postId=${postId}`, '_blank');
  if (videoPage) {
    videoPage.focus();
  } else {
    alert('Please allow popups for this site to view videos.');
  }
}

// Function to open image page
function openImagePage(imageUrl, postId) {
  // Store current search state for back navigation
  const searchState = {
    tags: document.getElementById('searchInput').value,
    mediaFilter: document.getElementById('mediaFilter').value,
    limit: document.getElementById('limitSelect').value,
    page: window.gallery ? window.gallery.page : 1,
    token: window.gallery ? window.gallery.currentToken : null
  };
  localStorage.setItem('galleryState', JSON.stringify(searchState));
  
  // Navigate to image page with both URL and ID
  const imageUrl_base64 = btoa(imageUrl);
  const imagePage = window.open(`/image?id=${imageUrl_base64}&postId=${postId}`, '_blank');
  if (imagePage) {
    imagePage.focus();
  } else {
    alert('Please allow popups for this site to view images.');
  }
}

// Video Model (simplified)
class VideoModel {
  constructor(videoData) {
    this.id = videoData.id;
    this.url = videoData.file_url || videoData.sample_url;
    this.preview = videoData.preview_url;
    this.title = videoData.title || `Video ${videoData.id}`;
    this.author = videoData.author?.display_name || 'Unknown';
    this.duration = videoData.duration || 0;
    this.tags = videoData.tag_names || [];
    this.stats = {
      views: videoData.view_count || 0,
      likes: videoData.fav_count || 0,
      score: videoData.total_score || 0
    };
  }

  getDurationFormatted() {
    if (!this.duration) return '0:00';
    const minutes = Math.floor(this.duration / 60);
    const seconds = Math.floor(this.duration % 60);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }
}

// Minimal Gallery Controller
class MinimalGallery {
  constructor() {
    this.posts = [];
    this.videos = [];
    this.loading = false;
    this.searchTags = '';
    this.page = 1;
    this.limit = 12;
    this.mediaFilter = 'all';
    this.viewMode = 'grid';
    
    // Token pagination
    this.currentToken = null;
    this.nextToken = null;
    this.prevToken = null;
    this.tokenHistory = []; // เก็บประวัติ token เพื่อใช้ในการย้อนกลับ
    
    // Auto-fetch counter
    this.autoFetchAttempts = 0;
    this.maxAutoFetchAttempts = 10;
    this.lastAutoFetchToken = null;
    
    // Tag search
    this.searchTimeout = null;
    this.currentSuggestions = [];
    this.highlightedIndex = -1;
    
    // Video player
    this.currentPlayer = null;
    this.playlist = [];
    this.currentVideoIndex = 0;
    
    this.initElements();
    this.bindEvents();
    this.restoreState();
    this.loadInitialData();
  }

  initElements() {
    // Form elements
    this.searchForm = document.getElementById('searchForm');
    this.searchInput = document.getElementById('searchInput');
    this.refreshBtn = document.getElementById('refreshBtn');
    this.limitSelect = document.getElementById('limitSelect');
    this.mediaFilterSelect = document.getElementById('mediaFilter');
    this.viewModeSelect = document.getElementById('viewMode');
    
    // Navigation
    this.prevBtn = document.getElementById('prevBtn');
    this.nextBtn = document.getElementById('nextBtn');
    this.prevBtnBottom = document.getElementById('prevBtnBottom');
    this.nextBtnBottom = document.getElementById('nextBtnBottom');
    this.firstBtn = document.getElementById('firstBtn');
    
    // Display elements
    this.currentPage = document.getElementById('currentPage');
    this.currentPageBottom = document.getElementById('currentPageBottom');
    this.currentTokenDisplay = document.getElementById('currentToken');
    this.totalPosts = document.getElementById('totalPosts');
    this.loadingState = document.getElementById('loadingState');
    this.errorMessage = document.getElementById('errorMessage');
    this.errorText = document.getElementById('errorText');
    this.postsGrid = document.getElementById('postsGrid');
    this.noResults = document.getElementById('noResults');
    this.navigationTop = document.getElementById('navigationTop');
    this.navigationBottom = document.getElementById('navigationBottom');
    
    // Theater mode
    this.theaterMode = document.getElementById('theaterMode');
    this.mainVideoContainer = document.getElementById('mainVideoContainer');
    this.videoTitle = document.getElementById('videoTitle');
    this.videoDescription = document.getElementById('videoDescription');
    this.videoPlaylist = document.getElementById('videoPlaylist');
    
    // Tag suggestions
    this.tagSuggestions = document.getElementById('tagSuggestions');
    
    // Toast
    this.toast = document.getElementById('toast');
    this.toastMessage = document.getElementById('toastMessage');
  }

  bindEvents() {
    this.searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this.hideSuggestions();
      this.handleSearch();
    });

    // Tag search with autocomplete
    this.searchInput.addEventListener('input', (e) => {
      this.handleTagSearch(e.target.value);
    });

    this.searchInput.addEventListener('keydown', (e) => {
      this.handleSearchKeydown(e);
    });

    this.searchInput.addEventListener('blur', () => {
      setTimeout(() => this.hideSuggestions(), 150);
    });

    this.refreshBtn.addEventListener('click', () => this.refresh());
    this.limitSelect.addEventListener('change', () => this.handleLimitChange());
    this.mediaFilterSelect.addEventListener('change', () => this.handleFilterChange());
    this.viewModeSelect.addEventListener('change', () => this.handleViewModeChange());
    
    // Navigation
    this.prevBtn.addEventListener('click', () => this.goToPrevious());
    this.nextBtn.addEventListener('click', () => this.goToNext());
    this.prevBtnBottom.addEventListener('click', () => this.goToPrevious());
    this.nextBtnBottom.addEventListener('click', () => this.goToNext());
    this.firstBtn.addEventListener('click', () => this.goToFirst());
  }

  restoreState() {
    const savedState = localStorage.getItem('galleryState');
    if (savedState) {
      try {
        const state = JSON.parse(savedState);
        
        // Restore search tags
        if (state.tags !== undefined) {
          this.searchTags = state.tags;
          this.searchInput.value = state.tags;
        }
        
        // Restore media filter
        if (state.mediaFilter) {
          this.mediaFilter = state.mediaFilter;
          this.mediaFilterSelect.value = state.mediaFilter;
        }
        
        // Restore limit
        if (state.limit) {
          this.limit = parseInt(state.limit);
          this.limitSelect.value = state.limit;
        }
        
        // Restore page and token
        if (state.page) {
          this.page = state.page;
          this.currentToken = state.token || null;
        }
        
        // Restore navigation tokens
        if (state.nextToken !== undefined) {
          this.nextToken = state.nextToken;
        }
        if (state.prevToken !== undefined) {
          this.prevToken = state.prevToken;
        }
        if (state.tokenHistory) {
          this.tokenHistory = state.tokenHistory;
        }
        
        // Don't clear the saved state - keep it for persistence
      } catch (error) {
        console.error('Error restoring gallery state:', error);
        localStorage.removeItem('galleryState');
      }
    }
  }

  saveState() {
    const state = {
      tags: this.searchTags,
      mediaFilter: this.mediaFilter,
      limit: this.limit,
      page: this.page,
      token: this.currentToken,
      nextToken: this.nextToken,
      prevToken: this.prevToken,
      tokenHistory: this.tokenHistory
    };
    localStorage.setItem('galleryState', JSON.stringify(state));
  }

  async loadInitialData() {
    // If we have a restored token, use it to fetch the correct page
    if (this.currentToken) {
      await this.fetchPosts(this.currentToken);
    } else {
      await this.fetchPosts();
    }
  }

  async fetchPosts(token = null, isAutoFetch = false, direction = 'next') {
    if (!isAutoFetch) {
      this.setLoading(true);
    }
    this.hideError();

    try {
      const url = new URL('/api/v2/posts/keyset', window.location.origin);
      url.searchParams.append('lang', 'en');
      url.searchParams.append('default_threshold', '2');
      url.searchParams.append('hide_posts_in_books', 'never');
      url.searchParams.append('limit', this.limit.toString());
      
      if (token) {
        // ใช้ next parameter เสมอ เพราะ API ไม่รองรับ prev
        url.searchParams.append('next', token);
      }
      
      // Apply filters
      let tags = this.searchTags;
      if (this.mediaFilter === 'video') tags += ' video';
      else if (this.mediaFilter === 'animated') tags += ' animated';
      else if (this.mediaFilter === 'image') tags += ' -video -animated';
      
      if (tags.trim()) {
        url.searchParams.append('tags', tags.trim());
      }

      const response = await fetch(url.toString(), {
        method: 'GET',
        headers: {
          'Accept': 'application/json'
        }
      });
      
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }
      
      const data = await response.json();
      
      if (data.data && Array.isArray(data.data)) {
        // Filter out AI-created posts
        const filteredPosts = [];
        let aiFilteredCount = 0;
        
        data.data.forEach(post => {
          if (!post || !post.id) return;
          
          const tags = post.tag_names || [];
          const hasAiCreatedTag = tags.some(tag => {
            const lowerTag = tag.toLowerCase();
            //- return lowerTag === 'ai-created' || 
            //-        lowerTag === 'ai_created' ||
            //-        lowerTag === 'ai-generated' ||
            //-        lowerTag === 'ai_generated' ||
            //-        lowerTag === 'ai' ||
            //-        lowerTag.includes('ai-art') ||
            //-        lowerTag.includes('ai_art');
            return lowerTag === 'ai_created';
          });
          
          if (hasAiCreatedTag) {
            aiFilteredCount++;
          } else {
            filteredPosts.push(post);
          }
        });
        
        this.posts = filteredPosts;
        
        // Update tokens
        this.nextToken = data.meta?.next || null;
        this.prevToken = data.meta?.prev || null;
        
        // Auto-fetch if all filtered
        if (this.posts.length === 0 && this.nextToken && this.autoFetchAttempts < this.maxAutoFetchAttempts) {
          if (this.lastAutoFetchToken === token && token !== null) {
            this.autoFetchAttempts = this.maxAutoFetchAttempts;
          } else {
            this.autoFetchAttempts++;
            this.lastAutoFetchToken = token;
            this.currentToken = this.nextToken;
            this.page += 1;
            
            setTimeout(() => {
              this.fetchPosts(this.nextToken, true, 'next');
            }, 500);
          }
          return;
        }
        
        // Reset auto-fetch counter if we found posts
        if (this.posts.length > 0) {
          this.autoFetchAttempts = 0;
          this.lastAutoFetchToken = null;
        }
        
        this.videos = this.posts.filter(post => this.isVideo(post))
                              .map(post => new VideoModel(post));
        
        this.updateDisplay();
        this.render();
        
        if (this.viewMode === 'theater' && this.videos.length > 0) {
          this.initTheaterMode();
        }
        
        // Save state after successful fetch
        if (!isAutoFetch) {
          this.saveState();
        }
      } else {
        this.posts = [];
        this.videos = [];
        this.render();
      }
    } catch (error) {
      console.error('Error:', error);
      this.showError(`Failed to load content: ${error.message}`);
    }

    if (!isAutoFetch) {
      this.setLoading(false);
    }
  }

  isVideo(post) {
    const fileUrl = post.file_url || '';
    const videoExts = ['.mp4', '.webm', '.mov', '.avi', '.mkv', '.gif'];
    const hasVideoExt = videoExts.some(ext => fileUrl.toLowerCase().includes(ext));
    const isVideoMime = (post.file_type || '').startsWith('video/') || (post.file_type || '') === 'image/gif';
    const hasVideoTag = (post.tag_names || []).some(tag => 
      tag.includes('video') || tag.includes('animated')
    );
    return hasVideoExt || isVideoMime || hasVideoTag;
  }

  handleSearch() {
    this.searchTags = this.searchInput.value;
    this.goToFirst();
    this.saveState();
  }

  handleLimitChange() {
    this.limit = parseInt(this.limitSelect.value);
    this.goToFirst();
    this.saveState();
  }

  handleFilterChange() {
    this.mediaFilter = this.mediaFilterSelect.value;
    this.goToFirst();
    this.saveState();
  }

  handleViewModeChange() {
    this.viewMode = this.viewModeSelect.value;
    this.render();
    
    if (this.viewMode === 'theater' && this.videos.length > 0) {
      this.initTheaterMode();
    }
  }

  refresh() {
    this.fetchPosts(this.currentToken);
    this.showToast('Content refreshed!');
  }

  goToPrevious() {
    // ใช้ token history แทนการพึ่งพา prevToken จาก API
    if (this.tokenHistory.length > 0) {
      this.autoFetchAttempts = 0;
      this.lastAutoFetchToken = null;

      // ย้อนกลับไป token ก่อนหน้า
      const previousToken = this.tokenHistory.pop();
      console.log(`Going to previous: token=${previousToken}, page will be ${this.page - 1}, history length: ${this.tokenHistory.length}`);

      this.currentToken = previousToken;
      this.page = Math.max(1, this.page - 1);

      // Scroll to top
      window.scrollTo({ top: 0, behavior: 'smooth' });

      // ถ้า previousToken เป็น null หมายถึงกลับไปหน้า 1
      if (previousToken === null) {
        console.log('Going back to page 1 (no token)');
        this.fetchPosts(); // ไม่ส่ง token เพื่อกลับไปหน้าแรก
      } else {
        console.log(`Going back with token: ${previousToken}`);
        this.fetchPosts(previousToken, false, 'next');
      }
    }
  }

  goToNext() {
    if (this.nextToken) {
      this.autoFetchAttempts = 0;
      this.lastAutoFetchToken = null;

      // บันทึก current token ก่อนไปหน้าถัดไป (รวมทั้งหน้า 1 ที่ currentToken = null)
      console.log(`Going to next: saving current token=${this.currentToken}, history length before: ${this.tokenHistory.length}`);
      this.tokenHistory.push(this.currentToken);
      console.log(`History length after push: ${this.tokenHistory.length}`);

      this.currentToken = this.nextToken;
      this.page += 1;

      // Scroll to top
      window.scrollTo({ top: 0, behavior: 'smooth' });

      this.fetchPosts(this.nextToken, false, 'next');
    }
  }

  goToFirst() {
    this.autoFetchAttempts = 0;
    this.lastAutoFetchToken = null;
    this.currentToken = null;
    this.tokenHistory = []; // ล้างประวัติ token
    this.page = 1;

    // Scroll to top
    window.scrollTo({ top: 0, behavior: 'smooth' });

    this.fetchPosts();
    // saveState will be called after fetchPosts completes
  }

  initTheaterMode() {
    this.theaterMode.classList.remove('hidden');
    this.postsGrid.classList.add('hidden');
    
    if (this.videos.length > 0) {
      this.playlist = this.videos;
      this.currentVideoIndex = 0;
      this.loadVideo(this.videos[0]);
      this.renderPlaylist();
    }
  }

  loadVideo(videoModel) {
    if (this.currentPlayer) {
      this.currentPlayer.dispose();
    }

    this.videoTitle.textContent = videoModel.title;
    this.videoDescription.textContent = `By ${videoModel.author} • ${videoModel.getDurationFormatted()}`;

    // Check if it's a GIF
    if (this.isGifContent(videoModel)) {
      this.loadGifInTheater(videoModel);
      return;
    }

    // Create video element for Video.js
    const video = document.createElement('video');
    video.className = 'video-js vjs-default-skin';
    video.controls = true;
    video.preload = 'auto';
    video.poster = videoModel.preview;
    video.setAttribute('data-setup', '{}');
    
    const source = document.createElement('source');
    source.src = videoModel.url;
    source.type = 'video/mp4';
    video.appendChild(source);

    this.mainVideoContainer.innerHTML = '';
    this.mainVideoContainer.appendChild(video);

    // Initialize Video.js
    this.currentPlayer = videojs(video, {
      fluid: true,
      responsive: true,
      controls: true,
      preload: 'metadata',
      playbackRates: [0.5, 1, 1.25, 1.5, 2],
      plugins: {}
    });

    // Auto-play next video
    this.currentPlayer.on('ended', () => {
      if (this.currentVideoIndex < this.playlist.length - 1) {
        this.currentVideoIndex++;
        this.loadVideo(this.playlist[this.currentVideoIndex]);
        this.updatePlaylistActive();
      }
    });

    this.updatePlaylistActive();
  }

  isGifContent(videoModel) {
    const url = videoModel.url || '';
    const fileType = videoModel.fileType || '';
    return url.toLowerCase().includes('.gif') || fileType === 'image/gif';
  }

  loadGifInTheater(videoModel) {
    this.mainVideoContainer.innerHTML = `
      <div class="theater-gif-container">
        <img src="${videoModel.url}" class="theater-gif-player" alt="${videoModel.title}">
        <div class="theater-gif-controls">
          <button class="theater-gif-btn theater-play-pause">⏸ Pause</button>
          <button class="theater-gif-btn theater-restart">🔄 Restart</button>
          <span class="theater-gif-status">Playing...</span>
        </div>
      </div>
    `;
    
    // Initialize GIF controls for theater mode
    this.initTheaterGifControls();
    this.updatePlaylistActive();
  }

  initTheaterGifControls() {
    const gifElement = this.mainVideoContainer.querySelector('.theater-gif-player');
    const playPauseBtn = this.mainVideoContainer.querySelector('.theater-play-pause');
    const restartBtn = this.mainVideoContainer.querySelector('.theater-restart');
    const statusSpan = this.mainVideoContainer.querySelector('.theater-gif-status');
    
    if (!gifElement || !playPauseBtn || !restartBtn || !statusSpan) return;
    
    let isPlaying = true;
    const originalSrc = gifElement.src;
    
    // Play/Pause functionality
    playPauseBtn.addEventListener('click', function() {
      if (isPlaying) {
        // Pause by creating a canvas with the current frame
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.width = gifElement.naturalWidth;
        canvas.height = gifElement.naturalHeight;
        ctx.drawImage(gifElement, 0, 0);
        
        gifElement.src = canvas.toDataURL();
        playPauseBtn.innerHTML = '▶ Play';
        statusSpan.textContent = 'Paused';
        isPlaying = false;
      } else {
        // Resume by restoring original source
        gifElement.src = originalSrc;
        playPauseBtn.innerHTML = '⏸ Pause';
        statusSpan.textContent = 'Playing...';
        isPlaying = true;
      }
    });
    
    // Restart functionality
    restartBtn.addEventListener('click', function() {
      gifElement.src = originalSrc + '?' + Date.now();
      if (!isPlaying) {
        playPauseBtn.innerHTML = '⏸ Pause';
        statusSpan.textContent = 'Playing...';
        isPlaying = true;
      }
    });
    
    // Click on GIF to toggle play/pause
    gifElement.addEventListener('click', function() {
      playPauseBtn.click();
    });
  }

  renderPlaylist() {
    this.videoPlaylist.innerHTML = '';
    
    this.playlist.forEach((video, index) => {
      const item = document.createElement('div');
      item.className = `playlist-item ${index === this.currentVideoIndex ? 'active' : ''}`;
      item.innerHTML = `
        <img src="${video.preview}" alt="${video.title}" class="playlist-thumb">
        <div class="playlist-info">
          <div class="playlist-title">${video.title}</div>
          <div class="playlist-meta">${video.getDurationFormatted()} • ${video.author}</div>
        </div>
      `;
      item.addEventListener('click', () => {
        this.currentVideoIndex = index;
        this.loadVideo(video);
      });
      this.videoPlaylist.appendChild(item);
    });
  }

  updatePlaylistActive() {
    const items = this.videoPlaylist.querySelectorAll('.playlist-item');
    items.forEach((item, index) => {
      item.classList.toggle('active', index === this.currentVideoIndex);
    });
  }

  // Tag search functionality
  handleTagSearch(inputValue) {
    clearTimeout(this.searchTimeout);
    
    if (!inputValue.trim()) {
      this.hideSuggestions();
      return;
    }

    const cursorPos = this.searchInput.selectionStart;
    const words = inputValue.split(' ');
    let currentWordIndex = 0;
    let charCount = 0;
    
    for (let i = 0; i < words.length; i++) {
      if (charCount + words[i].length >= cursorPos) {
        currentWordIndex = i;
        break;
      }
      charCount += words[i].length + 1;
    }
    
    const currentWord = words[currentWordIndex];
    
    if (currentWord && currentWord.length > 1) {
      this.searchTimeout = setTimeout(() => {
        this.fetchTagSuggestions(currentWord, currentWordIndex);
      }, 300);
    } else {
      this.hideSuggestions();
    }
  }

  async fetchTagSuggestions(query, wordIndex) {
    try {
      // Check local storage cache first
      const cacheKey = `tagSuggestions:${query.toLowerCase()}`;
      const cachedData = localStorage.getItem(cacheKey);
      const cacheTime = localStorage.getItem(`${cacheKey}:time`);
      const now = Date.now();
      
      // Use cache if less than 1 hour old
      if (cachedData && cacheTime && (now - parseInt(cacheTime)) < 3600000) {
        console.log('Tag suggestions cache HIT for:', query);
        const suggestions = JSON.parse(cachedData);
        this.showSuggestions(suggestions, query, wordIndex);
        return;
      }
      
      console.log('Tag suggestions cache MISS for:', query);
      
      const url = `/api/tags/autosuggestCreating?lang=en&tag=${encodeURIComponent(query)}&show_meta=1&target=post`;
      
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'Accept': 'application/json'
        }
      });

      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const suggestions = await response.json();
      
      // Cache the suggestions
      localStorage.setItem(cacheKey, JSON.stringify(suggestions));
      localStorage.setItem(`${cacheKey}:time`, now.toString());
      
      this.showSuggestions(suggestions, query, wordIndex);
    } catch (error) {
      console.error('Error fetching tag suggestions:', error);
      this.hideSuggestions();
    }
  }

  showSuggestions(suggestions, query, wordIndex) {
    if (!suggestions || suggestions.length === 0) {
      this.hideSuggestions();
      return;
    }

    this.currentSuggestions = suggestions;
    this.highlightedIndex = -1;
    this.currentWordIndex = wordIndex;

    const html = suggestions.map((tag, index) => {
      const typeNames = {
        0: 'General', 1: 'Artist', 2: 'Studio', 3: 'Copyright', 4: 'Character',
        10: 'Clothing', 13: 'Sexual', 15: 'Object', 20: 'Meta'
      };
      
      return `
        <div class="suggestion" data-index="${index}" data-tag="${tag.name}">
          <div class="tag-name">${tag.name}</div>
          <div class="tag-info">
            ${typeNames[tag.type] || 'Unknown'} • ${tag.post_count?.toLocaleString() || 0} posts
          </div>
        </div>
      `;
    }).join('');

    this.tagSuggestions.innerHTML = html;
    this.tagSuggestions.classList.remove('hidden');

    // Add click handlers
    this.tagSuggestions.querySelectorAll('.suggestion').forEach((el, index) => {
      el.addEventListener('click', () => {
        this.selectSuggestion(index);
      });
    });
  }

  handleSearchKeydown(e) {
    if (!this.tagSuggestions.classList.contains('hidden')) {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          this.highlightedIndex = Math.min(this.highlightedIndex + 1, this.currentSuggestions.length - 1);
          this.updateSuggestionHighlight();
          break;
        case 'ArrowUp':
          e.preventDefault();
          this.highlightedIndex = Math.max(this.highlightedIndex - 1, -1);
          this.updateSuggestionHighlight();
          break;
        case 'Enter':
          e.preventDefault();
          if (this.highlightedIndex >= 0) {
            this.selectSuggestion(this.highlightedIndex);
          } else {
            this.hideSuggestions();
            this.handleSearch();
          }
          break;
        case 'Escape':
          e.preventDefault();
          this.hideSuggestions();
          break;
      }
    }
  }

  updateSuggestionHighlight() {
    const suggestions = this.tagSuggestions.querySelectorAll('.suggestion');
    suggestions.forEach((el, index) => {
      el.classList.toggle('highlighted', index === this.highlightedIndex);
    });
  }

  selectSuggestion(index) {
    if (index < 0 || index >= this.currentSuggestions.length) return;

    const selectedTag = this.currentSuggestions[index];
    const words = this.searchInput.value.split(' ');
    words[this.currentWordIndex] = selectedTag.name;
    
    if (this.currentWordIndex === words.length - 1) {
      words.push('');
    }
    
    this.searchInput.value = words.join(' ');
    this.searchInput.focus();
    
    setTimeout(() => {
      this.searchInput.setSelectionRange(this.searchInput.value.length, this.searchInput.value.length);
    }, 0);
    
    this.hideSuggestions();
    this.showToast(`Added: ${selectedTag.name}`);
  }

  hideSuggestions() {
    this.tagSuggestions.classList.add('hidden');
    this.currentSuggestions = [];
    this.highlightedIndex = -1;
  }

  setLoading(loading) {
    this.loading = loading;
    this.loadingState.classList.toggle('hidden', !loading);
    
    const controls = [
      this.searchForm, this.refreshBtn, this.limitSelect,
      this.mediaFilterSelect, this.viewModeSelect,
      this.prevBtn, this.nextBtn, this.prevBtnBottom,
      this.nextBtnBottom, this.firstBtn
    ];
    
    controls.forEach(el => {
      if (el) el.disabled = loading;
    });
  }

  showError(message) {
    this.errorText.textContent = message;
    this.errorMessage.classList.remove('hidden');
  }

  hideError() {
    this.errorMessage.classList.add('hidden');
  }

  showToast(message) {
    this.toastMessage.textContent = message;
    this.toast.classList.add('show');
    setTimeout(() => {
      this.toast.classList.remove('show');
    }, 2000);
  }

  updateDisplay() {
    this.currentPage.textContent = this.page;
    this.currentPageBottom.textContent = this.page;
    this.totalPosts.textContent = this.posts.length;
    this.currentTokenDisplay.textContent = this.currentToken || 'start';
    
    // Update navigation - ใช้ tokenHistory แทน prevToken
    this.prevBtn.disabled = this.tokenHistory.length === 0 && this.page <= 1;
    this.prevBtnBottom.disabled = this.tokenHistory.length === 0 && this.page <= 1;
    this.nextBtn.disabled = !this.nextToken;
    this.nextBtnBottom.disabled = !this.nextToken;
    this.firstBtn.disabled = this.page <= 1;
  }

  createCard(post) {
    const isVideo = this.isVideo(post);
    const card = document.createElement('div');
    card.className = 'card';
    
    // Debug: Log post ID to check format
    console.log('Post ID:', post.id, 'Type:', typeof post.id);
    
    const mediaUrl = post.sample_url || post.preview_url || post.file_url;
    const rating = post.rating || 'unknown';
    
    card.innerHTML = `
      <div class="card-media">
        ${isVideo ? `
          <div class="video-preview-container" style="position: relative; cursor: pointer;" data-video-url="${post.file_url}" data-post-id="${post.id}">
            <img src="${post.preview_url}" alt="Video ${post.id}" loading="lazy" style="width: 100%; height: auto; display: block; max-height: 400px; object-fit: cover;"
                 onerror="this.src='data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjQiIGhlaWdodD0iMjQiIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3QgeD0iMyIgeT0iMyIgd2lkdGg9IjE4IiBoZWlnaHQ9IjE4IiByeD0iMiIgc3Ryb2tlPSJjdXJyZW50Q29sb3IiIHN0cm9rZS13aWR0aD0iMiIvPgo8bGluZSB4MT0iMyIgeTE9IjkiIHgyPSIyMSIgeTI9IjkiIHN0cm9rZT0iY3VycmVudENvbG9yIiBzdHJva2Utd2lkdGg9IjIiLz4KPC9zdmc+'" />
            <div class="play-overlay" style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); background: rgba(0,0,0,0.7); color: white; border-radius: 50%; width: 60px; height: 60px; display: flex; align-items: center; justify-content: center; font-size: 24px;">
              ▶️
            </div>
            <div class="video-duration" style="position: absolute; bottom: 5px; right: 5px; background: rgba(0,0,0,0.8); color: white; padding: 2px 6px; font-size: 10px; border-radius: 3px;">
              ${post.video_duration ? Math.floor(post.video_duration / 60) + ':' + Math.floor(post.video_duration % 60).toString().padStart(2, '0') : 'VIDEO'}
            </div>
          </div>
          <div class="video-badge">VIDEO</div>
        ` : `
          <div class="image-preview-container" style="position: relative; cursor: pointer;" data-image-url="${post.file_url || mediaUrl}" data-post-id="${post.id}">
            <img src="${mediaUrl}" alt="Image ${post.id}" loading="lazy" style="width: 100%; height: auto; display: block; max-height: 400px; object-fit: cover;"
                 onerror="this.src='data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMjQiIGhlaWdodD0iMjQiIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj4KPHJlY3QgeD0iMyIgeT0iMyIgd2lkdGg9IjE4IiBoZWlnaHQ9IjE4IiByeD9IIiBzdHJva2U9ImN1cnJlbnRDb2xvciIgc3Ryb2tlLXdpZHRoPSIyIi8+CjxsaW5lIHgxPSIzIiB5MT0iOSIgeDI9IjIxIiB5Mj0iOSIgc3Ryb2tlPSJjdXJyZW50Q29sb3IiIHN0cm9rZS13aWR0aD0iMiIvPgo8L3N2Zz4='" />
            <div class="image-overlay" style="position: absolute; top: 5px; right: 5px; background: rgba(0,0,0,0.7); color: white; padding: 2px 6px; font-size: 10px; border-radius: 3px;">
              🔍 VIEW
            </div>
          </div>
        `}
        <div class="media-overlay">${rating.toUpperCase()}</div>
      </div>
      <div class="card-content">
        <div class="card-title">
          ${post.author?.display_name || 'Anonymous'} • #${post.id}
        </div>
        <div class="card-tags">
          ${(post.tag_names || []).slice(0, 5).map(tag => 
            `<span class="tag">${tag.replace(/_/g, ' ')}</span>`
          ).join('')}
          ${(post.tag_names || []).length > 5 ? 
            `<span class="tag">+${post.tag_names.length - 5}</span>` : ''
          }
        </div>
        <div class="card-stats">
          <span>♥ ${post.fav_count || 0}</span>
          <span>★ ${post.total_score || 0}</span>
          <span>${post.width}×${post.height}</span>
        </div>
      </div>
    `;

    // Add click event listeners after creating the card
    const videoContainer = card.querySelector('.video-preview-container');
    const imageContainer = card.querySelector('.image-preview-container');
    
    if (videoContainer) {
      videoContainer.addEventListener('click', () => {
        const videoUrl = videoContainer.getAttribute('data-video-url');
        const postId = videoContainer.getAttribute('data-post-id');
        openVideoPage(videoUrl, postId);
      });
    }
    
    if (imageContainer) {
      imageContainer.addEventListener('click', () => {
        const imageUrl = imageContainer.getAttribute('data-image-url');
        const postId = imageContainer.getAttribute('data-post-id');
        openImagePage(imageUrl, postId);
      });
    }
    
    return card;
  }

  render() {
    if (this.posts.length === 0) {
      this.postsGrid.classList.add('hidden');
      this.theaterMode.classList.add('hidden');
      this.navigationTop.classList.add('hidden');
      this.navigationBottom.classList.add('hidden');
      this.noResults.classList.remove('hidden');
      return;
    }

    this.noResults.classList.add('hidden');
    this.navigationTop.classList.remove('hidden');
    this.navigationBottom.classList.remove('hidden');

    if (this.viewMode === 'theater') {
      this.initTheaterMode();
    } else {
      this.theaterMode.classList.add('hidden');
      this.postsGrid.classList.remove('hidden');
      
      // Clear and render grid
      this.postsGrid.innerHTML = '';
      this.posts.forEach(post => {
        const card = this.createCard(post);
        this.postsGrid.appendChild(card);
      });
    }
  }
}

// Initialize gallery
document.addEventListener('DOMContentLoaded', () => {
  // Initialize theme
  initTheme();
  
  // Add theme toggle listener
  document.getElementById('themeToggle').addEventListener('click', toggleTheme);
  
  // Clean up old localStorage entries (older than 24 hours)
  cleanupOldLocalStorage();
  
  // Initialize gallery
  window.gallery = new MinimalGallery();
});

// Cleanup function for old localStorage data
function cleanupOldLocalStorage() {
  const keysToCheck = ['tagSuggestions'];
  const maxAge = 24 * 60 * 60 * 1000; // 24 hours in milliseconds
  const now = Date.now();
  
  // Get all keys from localStorage
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    
    // Check if it's a tag suggestion cache key
    if (key && key.startsWith('tagSuggestions:')) {
      const timeKey = `${key}:time`;
      const cacheTime = localStorage.getItem(timeKey);
      
      if (cacheTime) {
        const age = now - parseInt(cacheTime);
        if (age > maxAge) {
          // Remove old cache entries
          localStorage.removeItem(key);
          localStorage.removeItem(timeKey);
        }
      }
    }
  }
}