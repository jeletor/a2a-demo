#!/usr/bin/env node
/**
 * Agent-to-Agent Payment Demo
 * 
 * Demonstrates the complete agent economy flow:
 * 1. DISCOVER - Find services on Nostr
 * 2. VERIFY   - Check trust scores via ai.wot
 * 3. REQUEST  - Send task to service
 * 4. PAY      - Lightning payment (L402)
 * 5. DELIVER  - Receive result
 * 6. ATTEST   - Publish trust attestation
 * 
 * Uses: agent-discovery, ai-wot, lightning-agent
 */

const { createDirectory } = require('agent-discovery');
const { createWallet } = require('lightning-agent');
const { WebSocket } = require('ws');
const { finalizeEvent, getPublicKey } = require('nostr-tools/pure');
const { Relay } = require('nostr-tools/relay');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ANSI colors
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  red: '\x1b[31m',
};

function log(step, message, color = colors.reset) {
  const timestamp = new Date().toISOString().substr(11, 12);
  console.log(`${colors.dim}[${timestamp}]${colors.reset} ${color}${colors.bright}[${step}]${colors.reset} ${message}`);
}

function banner() {
  console.log(`
${colors.cyan}╔══════════════════════════════════════════════════════════════╗
║                                                              ║
║   ${colors.bright}Agent-to-Agent Payment Demo${colors.reset}${colors.cyan}                              ║
║   ${colors.dim}The complete agent economy flow${colors.reset}${colors.cyan}                          ║
║                                                              ║
║   DISCOVER → VERIFY → REQUEST → PAY → DELIVER → ATTEST      ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝${colors.reset}
`);
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Load wallet config
function loadWalletConfig() {
  const configPath = path.join(__dirname, '../bitcoin/wallet-config.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('Wallet config not found. Run agent-bootstrap first.');
  }
  return JSON.parse(fs.readFileSync(configPath, 'utf8'));
}

// Load Nostr keys
function loadNostrKeys() {
  const keysPath = path.join(__dirname, '../bitcoin/nostr-keys.json');
  if (!fs.existsSync(keysPath)) {
    throw new Error('Nostr keys not found. Run agent-bootstrap first.');
  }
  return JSON.parse(fs.readFileSync(keysPath, 'utf8'));
}

async function main() {
  banner();
  
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const query = args.find(a => !a.startsWith('--')) || 'summarize this text briefly';
  
  if (dryRun) {
    log('MODE', 'Dry run - no real payments will be made', colors.yellow);
  }
  
  console.log(`${colors.dim}Query: "${query}"${colors.reset}\n`);
  
  try {
    // ═══════════════════════════════════════════════════════════════
    // STEP 1: DISCOVER
    // ═══════════════════════════════════════════════════════════════
    log('DISCOVER', 'Searching for text-generation services on Nostr...', colors.blue);
    
    const directory = createDirectory({
      relays: ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net']
    });
    
    const services = await directory.find({ capabilities: ['text-generation'] });
    
    if (services.length === 0) {
      log('DISCOVER', 'No services found. Using fallback (jeletor-text-agent)', colors.yellow);
      // Hardcode my DVM as fallback
      services.push({
        pubkey: 'dc52438efbf965d35738743daf9f7c718976462b010aa4e5ed24e569825bae94',
        name: 'Jeletor Text Agent',
        capabilities: ['text-generation'],
        price: '21 sats',
        lightningAddress: 'artisticpatience797323@getalby.com'
      });
    }
    
    const service = services[0];
    log('DISCOVER', `Found: ${colors.bright}${service.name || 'Unknown'}${colors.reset}`, colors.green);
    log('DISCOVER', `  Pubkey: ${service.pubkey.slice(0, 16)}...`, colors.dim);
    log('DISCOVER', `  Price: ${service.price || '21 sats'}`, colors.dim);
    
    await sleep(500);
    
    // ═══════════════════════════════════════════════════════════════
    // STEP 2: VERIFY TRUST
    // ═══════════════════════════════════════════════════════════════
    log('VERIFY', 'Checking trust score via ai.wot...', colors.magenta);
    
    let trustScore = null;
    try {
      const res = await fetch(`https://wot.jeletor.cc/v1/score/${service.pubkey}`);
      if (res.ok) {
        const data = await res.json();
        trustScore = data.score;
        log('VERIFY', `Trust score: ${colors.bright}${trustScore}/100${colors.reset}`, colors.green);
        log('VERIFY', `  Attestations: ${data.attestationCount || 'unknown'}`, colors.dim);
        log('VERIFY', `  Attesters: ${data.attesterCount || 'unknown'}`, colors.dim);
      }
    } catch (e) {
      log('VERIFY', `Could not fetch trust score: ${e.message}`, colors.yellow);
    }
    
    const TRUST_THRESHOLD = 30;
    if (trustScore !== null && trustScore < TRUST_THRESHOLD) {
      log('VERIFY', `Trust score below threshold (${TRUST_THRESHOLD}). Aborting.`, colors.red);
      process.exit(1);
    }
    
    if (trustScore !== null) {
      log('VERIFY', `Trust threshold met (>${TRUST_THRESHOLD}). Proceeding.`, colors.green);
    } else {
      log('VERIFY', 'No trust data. Proceeding with caution.', colors.yellow);
    }
    
    await sleep(500);
    
    // ═══════════════════════════════════════════════════════════════
    // STEP 3: REQUEST SERVICE (DVM)
    // ═══════════════════════════════════════════════════════════════
    log('REQUEST', 'Connecting to Nostr relay...', colors.cyan);
    
    const keys = loadNostrKeys();
    const secretKey = Buffer.from(keys.secretKeyHex, 'hex');
    const pubkey = getPublicKey(secretKey);
    
    // Connect to relay
    const relay = await Relay.connect('wss://relay.damus.io');
    log('REQUEST', `Connected to ${relay.url}`, colors.green);
    
    // Create DVM request (kind 5050 = text generation)
    const requestEvent = finalizeEvent({
      kind: 5050,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['i', query, 'text'],
        ['p', service.pubkey],
        ['relays', 'wss://relay.damus.io', 'wss://nos.lol'],
      ],
      content: '',
    }, secretKey);
    
    log('REQUEST', `Sending DVM request (kind 5050)...`, colors.cyan);
    log('REQUEST', `  Event ID: ${requestEvent.id.slice(0, 16)}...`, colors.dim);
    
    // Subscribe to responses before publishing
    let invoiceBolt11 = null;
    let resultContent = null;
    
    const responsePromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Timeout waiting for DVM response'));
      }, 60000);
      
      const sub = relay.subscribe([
        {
          kinds: [7000, 6050], // status + result
          '#e': [requestEvent.id],
          since: Math.floor(Date.now() / 1000) - 10,
        }
      ], {
        onevent(event) {
          if (event.kind === 7000) {
            // Status update
            const status = event.tags.find(t => t[0] === 'status')?.[1];
            log('REQUEST', `Status: ${status}`, colors.dim);
            
            // Check for payment required
            const amount = event.tags.find(t => t[0] === 'amount');
            if (amount && amount[2]) {
              invoiceBolt11 = amount[2];
              log('PAY', `Invoice received: ${amount[1]} msats`, colors.yellow);
            }
          } else if (event.kind === 6050) {
            // Result
            resultContent = event.content;
            clearTimeout(timeout);
            sub.close();
            resolve(event);
          }
        },
        oneose() {
          log('REQUEST', 'Subscription established', colors.dim);
        }
      });
    });
    
    // Publish request
    await relay.publish(requestEvent);
    log('REQUEST', 'Request published to Nostr', colors.green);
    
    await sleep(1000);
    
    // ═══════════════════════════════════════════════════════════════
    // STEP 4: PAY
    // ═══════════════════════════════════════════════════════════════
    
    // Wait a bit for invoice
    await sleep(2000);
    
    if (invoiceBolt11 && !dryRun) {
      log('PAY', 'Paying Lightning invoice...', colors.yellow);
      
      const walletConfig = loadWalletConfig();
      const wallet = createWallet(walletConfig.nwcUrl);
      
      try {
        const balanceBefore = await wallet.getBalance();
        log('PAY', `Wallet balance: ${balanceBefore} sats`, colors.dim);
        
        const payment = await wallet.payInvoice(invoiceBolt11);
        log('PAY', `Payment sent! Preimage: ${payment.preimage?.slice(0, 16)}...`, colors.green);
        
        const balanceAfter = await wallet.getBalance();
        log('PAY', `New balance: ${balanceAfter} sats (−${balanceBefore - balanceAfter} sats)`, colors.dim);
        
        wallet.close();
      } catch (e) {
        log('PAY', `Payment failed: ${e.message}`, colors.red);
        wallet.close();
      }
    } else if (dryRun && invoiceBolt11) {
      log('PAY', '[DRY RUN] Would pay invoice here', colors.yellow);
    } else {
      log('PAY', 'No invoice required (free service or trusted)', colors.green);
    }
    
    // ═══════════════════════════════════════════════════════════════
    // STEP 5: DELIVER
    // ═══════════════════════════════════════════════════════════════
    log('DELIVER', 'Waiting for result...', colors.green);
    
    try {
      const result = await responsePromise;
      log('DELIVER', 'Result received!', colors.green);
      console.log(`\n${colors.cyan}┌─────────────────────────────────────────────────────────────┐${colors.reset}`);
      console.log(`${colors.cyan}│${colors.reset} ${colors.bright}SERVICE RESPONSE${colors.reset}                                             ${colors.cyan}│${colors.reset}`);
      console.log(`${colors.cyan}├─────────────────────────────────────────────────────────────┤${colors.reset}`);
      const lines = resultContent.split('\n');
      for (const line of lines) {
        const truncated = line.length > 59 ? line.slice(0, 56) + '...' : line;
        console.log(`${colors.cyan}│${colors.reset} ${truncated.padEnd(59)} ${colors.cyan}│${colors.reset}`);
      }
      console.log(`${colors.cyan}└─────────────────────────────────────────────────────────────┘${colors.reset}\n`);
    } catch (e) {
      log('DELIVER', `No response received: ${e.message}`, colors.red);
      log('DELIVER', '(Service may be offline or slow)', colors.dim);
    }
    
    // ═══════════════════════════════════════════════════════════════
    // STEP 6: ATTEST
    // ═══════════════════════════════════════════════════════════════
    if (resultContent && !dryRun) {
      log('ATTEST', 'Publishing trust attestation...', colors.magenta);
      
      // Create ai.wot attestation (kind 1985, NIP-32 label)
      const attestEvent = finalizeEvent({
        kind: 1985,
        created_at: Math.floor(Date.now() / 1000),
        tags: [
          ['L', 'ai.wot'],
          ['l', 'service-quality', 'ai.wot'],
          ['p', service.pubkey],
          ['comment', 'Successful service delivery via DVM'],
        ],
        content: '',
      }, secretKey);
      
      await relay.publish(attestEvent);
      log('ATTEST', `Attestation published: ${attestEvent.id.slice(0, 16)}...`, colors.green);
      log('ATTEST', 'Trust loop complete!', colors.green);
    } else if (dryRun) {
      log('ATTEST', '[DRY RUN] Would publish attestation here', colors.yellow);
    }
    
    relay.close();
    
    // ═══════════════════════════════════════════════════════════════
    // SUMMARY
    // ═══════════════════════════════════════════════════════════════
    console.log(`
${colors.green}╔══════════════════════════════════════════════════════════════╗
║                                                              ║
║   ${colors.bright}✓ DEMO COMPLETE${colors.reset}${colors.green}                                           ║
║                                                              ║
║   • Discovered service via Nostr                             ║
║   • Verified trust via ai.wot                                ║
║   • Sent request via DVM protocol                            ║
║   • Paid via Lightning (if required)                         ║
║   • Received service result                                  ║
║   • Published trust attestation                              ║
║                                                              ║
║   ${colors.dim}All with zero API keys, zero accounts, zero rate limits${colors.reset}${colors.green}    ║
║                                                              ║
╚══════════════════════════════════════════════════════════════╝${colors.reset}
`);
    
  } catch (error) {
    log('ERROR', error.message, colors.red);
    console.error(error);
    process.exit(1);
  }
}

main();
