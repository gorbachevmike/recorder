import express, { json, urlencoded } from 'express';
import { WebSocketServer } from 'ws';
import * as mediasoup from 'mediasoup';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import morgan from 'morgan';
import cors from 'cors';
import type { IWebRTCMessage } from './interfaces.js';
import { execa } from 'execa';

const PORT = 5002;

const app = express()
  .disable('x-powered-by')
  .use(morgan('dev'))
  .use(urlencoded({ extended: true }))
  .use(json())
  .use(cors());

const server = app.listen(PORT, () => {
  console.log(`Server started ${PORT}`);
});
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit('connection', ws, request);
  });
});

const worker = await mediasoup.createWorker();

worker.on('died', () => {
  console.error('mediasoup worker died, exiting...');
  process.exit(1);
});

const router = await worker.createRouter({
  mediaCodecs: [
    {
      kind: 'audio',
      mimeType: 'audio/opus',
      clockRate: 48_000,
      channels: 2,
      parameters: { minptime: 10, useinbandfec: 1 },
    },
  ],
});

// peerId -> { ws, transports:[], producer? }
const peers = new Map();

function reply(peerId: string, payload: any): void {
  const peer = peers.get(peerId);

  peer.ws.send(JSON.stringify(payload));
}

wss.on('connection', (ws) => {
  const peerId = randomUUID();
  peers.set(peerId, { ws, transports: [], producer: null });
  console.log('peer connected', peerId);

  ws.on('message', async (buff) => {
    const { id, type, data } = JSON.parse(buff.toString()) as IWebRTCMessage;

    switch (type) {
      case 'get-rtp-capabilities': {
        reply(peerId, { id, type: 'rtp-capabilities', data: router.rtpCapabilities });
        return;
      }
      case 'create-send-transport': {
        const transport = await createWebRtcTransport();
        peers.get(peerId).transports.push(transport);

        // ICE candidates от сервера пересылаем клиенту
        transport.on('dtlsstatechange', (s) => {
          console.log('DTLS state', s);
        });

        reply(peerId, {
          id,
          type: 'send-transport-created',
          data: {
            id: transport.id,
            iceParameters: transport.iceParameters,
            iceCandidates: transport.iceCandidates,
            dtlsParameters: transport.dtlsParameters,
          },
        });
        return;
      }
      case 'connect-transport': {
        const transport = peers.get(peerId).transports.find((t: any) => t.id === data.id);
        await transport.connect({ dtlsParameters: data.dtlsParameters });
        reply(peerId, { id, type: 'transport-connected' });
        return;
      }
      case 'produce-audio': {
        const transport = peers.get(peerId).transports.find((t: any) => t.id === data.transportId);
        const { kind, rtpParameters } = data;
        const producer = await transport.produce({ kind, rtpParameters });
        peers.get(peerId).producer = producer;

        reply(peerId, { id, type: 'produced', data: { id: producer.id } });

        await pipeToFfmpeg(producer);
        break;
      }
      default: {
        reply(peerId, { id, type: 'error', error: 'unknown type' });
        break;
      }
    }
  });

  ws.on('close', () => {
    const peer = peers.get(peerId);

    peer?.transport.forEach((t: any) => {
      t.close();
    });

    peer?.producer?.close();
    peers.delete(peerId);
    console.log('peer disconnected', peerId);
  });
});

async function createWebRtcTransport() {
  const transport = await router.createWebRtcTransport({
    listenIps: [{ ip: '0.0.0.0' }],
    enableUdp: true,
    enableTcp: true,
    preferUdp: true,
  });
  return transport;
}

async function pipeToFfmpeg(producer: any) {
  const plain = await router.createPlainTransport({
    listenIp: { ip: '127.0.0.1' },
    rtcpMux: true,
    comedia: false,
  });

  const remoteRtpPort = 5004; // выберите свободный
  await plain.connect({ ip: '127.0.0.1', port: remoteRtpPort });

  const consumer = await plain.consume({
    producerId: producer.id,
    rtpCapabilities: router.rtpCapabilities,
    paused: false,
  });

  const codec = consumer.rtpParameters.codecs[0]; // обычно 100
  const channels = codec?.channels || 2;
  const sdp =
    [
      'v=0',
      'o=- 0 0 IN IP4 127.0.0.1',
      's=mediasoup-audio',
      'c=IN IP4 127.0.0.1',
      't=0 0',
      `m=audio ${remoteRtpPort} RTP/AVP ${codec?.payloadType}`,
      `a=rtpmap:${codec?.payloadType} ${codec?.mimeType.split('/')[1]}/${codec?.clockRate}/${channels}`,
      `a=fmtp:${codec?.payloadType} minptime=10;useinbandfec=1`,
      'a=sendonly',
    ].join('\n') + '\n';
  fs.writeFileSync('audio.sdp', sdp);

  const ff = execa('ffmpeg', [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'warning',
    '-protocol_whitelist',
    'file,udp,rtp',
    '-i',
    'audio.sdp',
    '-vn',
    '-acodec',
    'pcm_s16le',
    '-ar',
    '16000',
    '-ac',
    '1',
    'out.wav',
  ]);
  ff.on('close', (code) => {
    console.log('ffmpeg exit', code);
  });

  return { plain, consumer, ff };
}
