// Scroll animation for header
document.addEventListener('DOMContentLoaded', function() {
  const header = document.querySelector('header');
  const headerTitle = document.querySelector('header h1');
  const pushButton = document.querySelector('.btn-push');
  
  // Initial state
  let lastScrollY = window.scrollY;
  
  function updateHeader() {
    const currentScrollY = window.scrollY;
    
    if (currentScrollY > 50) {
      header.classList.add('scrolled');
    } else {
      header.classList.remove('scrolled');
    }
    
    lastScrollY = currentScrollY;
  }
  
  // Throttle scroll events for better performance
  let ticking = false;
  function onScroll() {
    if (!ticking) {
      requestAnimationFrame(() => {
        updateHeader();
        ticking = false;
      });
      ticking = true;
    }
  }
  
  window.addEventListener('scroll', onScroll, { passive: true });
  
  // Initialize header state
  updateHeader();
});