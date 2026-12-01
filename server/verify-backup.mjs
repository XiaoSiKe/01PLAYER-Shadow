import { workerData } from 'node:worker_threads';
import { verifySnapshotFiles } from './storage.mjs';

verifySnapshotFiles(workerData);
