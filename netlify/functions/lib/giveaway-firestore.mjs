import { getFirestore } from 'firebase-admin/firestore';
import firebase from './game-manage-firebase.js';

export function getGiveawayDb() {
  // Keep the Firestore import explicit so the Netlify production bundle
  // includes the SDK subpath instead of relying on a lazy CommonJS require.
  return getFirestore(firebase.getFirebaseApp());
}
