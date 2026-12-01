import { demo, publicView } from '../lib/engine.js';
import { route, send } from '../lib/http.js';

// Loads a scripted sample campaign (all outcomes) without touching real runs.
export default route('POST', async (req, res) => send(res, 200, publicView(await demo())));
