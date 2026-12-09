// GlitchRealm Game Launcher with Playtime Tracking
// This script manages launching games and tracking playtime

class GameLauncher {
    constructor() {
        this.games = {
            'coderunner': {
                id: 'coderunner',
                name: 'CodeRunner',
                path: 'Games/CodeRunner/index.html',
                iconUrl: 'assets/game logos/coderunner logo.png'
            },
            'bytesurge': {
                id: 'bytesurge',
                name: 'ByteSurge',
                path: 'Games/ByteSurge/index.html',
                iconUrl: 'assets/game logos/bytesurge.png'
            },
            'neurocore-byte-wars': {
                id: 'neurocore-byte-wars',
                name: 'NeuroCore: Byte Wars',
                path: 'Games/ByteWars/index.html',
                iconUrl: 'assets/game logos/neurocore byte wars logo.png'
            }
        };
        
        // Playtime tracking properties
        this.currentSession = null;
        this.syncInterval = null;
        
        // Initialize when document is loaded
        document.addEventListener('DOMContentLoaded', this.init.bind(this));
    }
    
    
    // Initialize the launcher
    init() {
        
        // Find all game launch buttons
        const launchButtons = document.querySelectorAll('[data-game-launch]');
        
        // Add click handlers
        launchButtons.forEach(button => {
            const gameId = button.getAttribute('data-game-launch');
            if (this.games[gameId]) {
                button.addEventListener('click', (e) => {
                    e.preventDefault();
                    this.launchGame(gameId);
                });
            }
        });
    }
    
    // Launch a game
    launchGame(gameId) {
        const game = this.games[gameId];
        if (!game) {
            console.error(`Game not found: ${gameId}`);
            return;
        }
        
        
        // No traditional account is required to launch a game
        this.openGameWindow(game);
    }
    
    // Open the game in a new window or tab
    openGameWindow(game) {
        // First-party analytics: build the Play attribution snapshot, stamp
        // attribution params onto the game URL and start playtime tracking
        let playId = null;
        let gameUrl = `${window.location.origin}/${game.path}`;
        try {
            const res = window.grAnalytics && window.grAnalytics.playClick && window.grAnalytics.playClick({
                gameId: game.id,
                gameName: game.name,
                gameUrl: gameUrl
            });
            if (res && res.url) gameUrl = res.url;
            if (res) playId = res.playId;
        } catch (e) { /* analytics must never block launching */ }

        // Open the game
        const gameWindow = window.open(gameUrl, `_blank`);

        // Start playtime accounting (uses the window handle to detect the end).
        // This must run BEFORE the gameStarted event below — the analytics
        // compat bridge also listens for that event, but skips it once a play
        // is already active. Dispatching first used to create a duplicate
        // play session that was immediately ended as "superseded".
        try {
            window.grAnalytics && window.grAnalytics.startPlay && window.grAnalytics.startPlay({
                gameId: game.id,
                gameName: game.name,
                playId: playId,
                gameWindow: gameWindow
            });
        } catch (e) { /* ignore */ }

        // Trigger game start event for other listeners (compat bridge no-ops
        // because a play is already active)
        const gameStartEvent = new CustomEvent('gameStarted', { 
            detail: { gameId: game.id, gameName: game.name }
        });
        window.dispatchEvent(gameStartEvent);
        
        // Set up event listener for when the game window closes
        if (gameWindow) {
            // For modern browsers that support this
            gameWindow.addEventListener('beforeunload', () => {
                const gameEndEvent = new CustomEvent('gameEnded', { 
                    detail: { gameId: game.id, gameName: game.name }
                });
                window.dispatchEvent(gameEndEvent);
            });
            
            // Alternative approach using focus check
            const checkGameWindow = setInterval(() => {
                if (gameWindow.closed) {
                    clearInterval(checkGameWindow);
                    const gameEndEvent = new CustomEvent('gameEnded', { 
                        detail: { gameId: game.id, gameName: game.name }
                    });
                    window.dispatchEvent(gameEndEvent);
                }
            }, 1000);
        }
    }
}

// Create and export the launcher
const gameLauncher = new GameLauncher();
window.GlitchRealmGameLauncher = gameLauncher;
