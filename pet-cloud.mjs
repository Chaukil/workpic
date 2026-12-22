import { readFileSync } from 'node:fs';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getFunctions } from 'firebase-admin/functions';
import { defineString } from 'firebase-functions/params';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';

const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
const shared = source.split('// BEGIN SHARED HELPERS\n')[1].split('// END SHARED HELPERS')[0];
const helpers = await import('data:text/javascript;base64,' + Buffer.from(shared + `
    export { ATTENDANCE_PET_BRANCHES, attendancePetActivityTime, attendancePetRecords,
        attendancePetView, buildPetComparison, transitionPetHousehold, petBattleFighter,
        petBattleChangeWeight, petBattlePower, petBattleBudget, petBattleSimulation, petBattleTime,
        petBattleSettleXp, petBattleCompletePet, petBattleHistoryFighters, makePetBattleBot,
        petBotBattleUsage, petBotSpendTurn, petBattleRecordResult, petBattleRps, PET_TEAM_ASSIST, PET_BOT_DIFFICULTIES,
        petTeamOpenSlots, petTeamMoveToOpenSlot, petTeamJoin, petTeamPreview, petTeamPendingInvite,
        petTeamToggleBot, petTeamCaptains, petTeamBotFighter, petTeamInviteRetryAt, petTeamStakeGrams, petBattleEndAt, PET_BATTLE_STEP_MS };
`).toString('base64'));
const { ATTENDANCE_PET_BRANCHES, attendancePetActivityTime, attendancePetRecords,
    attendancePetView, buildPetComparison, transitionPetHousehold, petBattleFighter,
    petBattleChangeWeight, petBattlePower, petBattleBudget, petBattleSimulation, petBattleTime,
    petBattleSettleXp, petBattleCompletePet, petBattleHistoryFighters, makePetBattleBot,
    petBotBattleUsage, petBotSpendTurn, petBattleRecordResult, petBattleRps, PET_TEAM_ASSIST, PET_BOT_DIFFICULTIES,
    petTeamOpenSlots, petTeamMoveToOpenSlot, petTeamJoin, petTeamPreview, petTeamPendingInvite,
    petTeamToggleBot, petTeamCaptains, petTeamBotFighter, petTeamInviteRetryAt, petTeamStakeGrams, petBattleEndAt, PET_BATTLE_STEP_MS } = helpers;

initializeApp();
const db = getFirestore();
const firebaseAuth = getAuth();
const region = 'us-central1';
const adminUid = defineString('PET_ADMIN_UID');
const profiles = db.collection('petProfiles');
const battles = db.collection('petCloudBattles');
const legacy = db.collection('users');
const directory = db.collection('userDirectory');
const week = 7 * 86400000;
const pageSize = 20;
let rankingCache;

function requireId(value) {
    if (typeof value !== 'string' || !value || value.length > 128 || value.includes('/') || value === '.' || value === '..') {
        throw new HttpsError('invalid-argument', 'Mã hồ sơ hoặc mã trận không hợp lệ.');
    }
    return value;
}

function activityPatch(pet, now) {
    return { attendancePet: pet, activityAt: attendancePetActivityTime(pet, now) };
}

function safeName(value) {
    return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : 'Thành viên';
}

function userDirectoryEntry(profile) {
    return {
        uid: profile.uid,
        displayName: safeName(profile.displayName || profile.email?.split('@')[0]),
        avatar: typeof profile.avatar === 'string' ? profile.avatar : null,
        status: typeof profile.status === 'string' ? profile.status : profile.disabled === true ? 'inactive' : 'active'
    };
}

async function openProfile(uid) {
    const ref = profiles.doc(uid);
    const existing = await ref.get();
    if (existing.exists) return existing.data();
    return db.runTransaction(async tx => {
        const current = await tx.get(ref);
        if (current.exists) return current.data();
        const snapshot = await tx.get(legacy.where('uid', '==', uid));
        const docs = [...snapshot.docs].sort((a, b) => a.id.localeCompare(b.id));
        if (!docs.length) throw new HttpsError('failed-precondition', 'Chưa tìm thấy hồ sơ thành viên.');
        if (docs.some(doc => Object.keys(doc.data().petBattleLocks || {}).length)) {
            throw new HttpsError('failed-precondition', 'Cần chốt hoặc hủy trận cũ trước khi chuyển hồ sơ.');
        }
        const now = Date.now(), profile = docs[0].data();
        const { pet } = transitionPetHousehold(profile.attendancePet, 'init', now);
        const data = { uid, name: safeName(profile.displayName || profile.email?.split('@')[0]),
            petBattleLocks: {}, ...activityPatch(pet, now) };
        tx.create(ref, data);
        for (const doc of docs) {
            const old = doc.data();
            if (Object.hasOwn(old, 'attendancePet') || Object.hasOwn(old, 'petBattleLocks')) {
                if (doc.id !== docs[0].id) {
                    const backup = {};
                    if (Object.hasOwn(old, 'attendancePet')) backup.attendancePet = old.attendancePet;
                    if (Object.hasOwn(old, 'petBattleLocks')) backup.petBattleLocks = old.petBattleLocks;
                    tx.set(ref.collection('legacyCopies').doc(doc.id), backup);
                }
                tx.update(doc.ref, { attendancePet: FieldValue.delete(), petBattleLocks: FieldValue.delete() });
            }
        }
        return data;
    });
}

async function care(uid, data, admin) {
    const action = typeof data.action === 'string' ? data.action : '';
    const branch = action.startsWith('branch:') && Object.hasOwn(ATTENDANCE_PET_BRANCHES, action.slice(7));
    const allowed = admin ? ['feed', 'checkin', 'revive', 'hatch', 'evolve', 'egg', 'level', 'xp'].includes(action)
        : ['feed', 'feed-all', 'checkin', 'revive'].includes(action) || action.startsWith('rename:');
    if (!allowed && !branch) throw new HttpsError('invalid-argument', 'Thao tác thú cưng không hợp lệ.');
    const targetId = requireId(data.petId);
    const ref = profiles.doc(uid);
    return db.runTransaction(async tx => {
        const doc = await tx.get(ref);
        if (!doc.exists) throw new HttpsError('failed-precondition', 'Chưa mở hồ sơ thú cưng.');
        const profile = doc.data(), now = Date.now();
        const held = Object.values(profile.petBattleLocks || {}).some(lock => lock.petId === targetId);
        if (held && (action === 'revive' || action === 'egg')) {
            throw new HttpsError('failed-precondition', 'Hãy chốt trận đang giữ cược trước khi hồi sinh hoặc trở về trứng.');
        }
        const change = transitionPetHousehold(profile.attendancePet, action, now, targetId, admin ? Number(data.level) : null);
        if (change.changed) tx.update(ref, activityPatch(change.pet, now));
        return change;
    });
}

function deadline(match) {
    if (match.mode === 'teams' && match.status === 'fighting') return petBattleEndAt(match);
    if (match.mode === 'teams' && ['lobby', 'team-rps', 'team-target'].includes(match.status)) return match.phaseDeadline;
    if (match.status === 'invited') return match.expiresAt;
    if (match.status === 'ready') return match.readyDeadline;
    if (match.status === 'fighting') return petBattleTime(match.startedAt) + 2000 + match.turns.length * PET_BATTLE_STEP_MS;
    return null;
}

function reservedProfile(profile, player, match, id) {
    const lock = profile?.petBattleLocks?.[id];
    if (!lock || lock.petId !== player.petId || lock.stakeGrams !== match.stakeGrams) {
        throw new HttpsError('failed-precondition', 'Không tìm thấy khoản cược của thú cưng.');
    }
    return lock;
}

function settleProfile(profile, player, match, id, endedAt, now, finished) {
    const lock = reservedProfile(profile, player, match, id);
    const teams = match.mode === 'teams';
    const decided = teams ? match.winnerTeam !== null : !!match.winnerUid;
    const won = teams ? match.winnerTeam === player.team : match.winnerUid === player.uid;
    const stake = teams ? Math.min(lock.stakeGrams, petTeamStakeGrams(match)) : lock.stakeGrams;
    const amount = lock.stakeGrams + (finished && decided ? (won ? stake : -stake) : 0);
    let pet = amount ? petBattleChangeWeight(profile.attendancePet, player.petId, amount, now) : profile.attendancePet;
    let xpChange = 0;
    if (finished) {
        if (decided) {
            const xp = petBattleSettleXp(pet, player.petId, won ? 1 : -1, now);
            pet = xp.pet; xpChange = xp.change;
        }
        const opponent = teams ? match.players[(match.players.indexOf(player) + 2) % 4] : match.players.find(other => other.uid !== player.uid);
        const entry = { id, endedAt, result: decided ? (won ? 'win' : 'loss') : 'draw',
            opponentName: opponent.name, ...petBattleHistoryFighters(player, opponent),
            xpDelta: xpChange, weightDelta: amount - lock.stakeGrams };
        pet = petBattleRecordResult(pet, player.petId, entry, now);
    }
    const locks = { ...profile.petBattleLocks };
    delete locks[id];
    return { patch: { ...activityPatch(pet, now), petBattleLocks: locks }, xpChange };
}

async function settle(id, expectedAt = null, uid = null) {
    const ref = battles.doc(requireId(id));
    return db.runTransaction(async tx => {
        const snapshot = await tx.get(ref), match = snapshot.data();
        if (!match || (uid && !match.participantUids.includes(uid))) throw new HttpsError('not-found', 'Không tìm thấy trận đấu.');
        const at = deadline(match), now = Date.now();
        if (!at || (expectedAt !== null && expectedAt !== at)) return match;
        if (now < at) {
            if (expectedAt !== null) throw new Error('Task dispatched before the match deadline.');
            return match;
        }
        if (match.mode === 'teams' && ['team-rps', 'team-target'].includes(match.status)) {
            const result = match.status === 'team-rps'
                ? teamTargetPhase(randomInt(2), now)
                : startTeamFight(match, id, now);
            if (match.status === 'team-rps') tx.delete(ref.collection('private').doc('rps'));
            tx.update(ref, result);
            return { ...match, ...result };
        }
        const finished = match.status === 'fighting';
        const people = match.players.filter(player => !player.bot);
        const owners = await Promise.all(people.map(player => tx.get(
            match.mode === 'teams' ? (match.cloudProfiles ? profiles : legacy).doc(player.profileId) : profiles.doc(player.uid))));
        const claims = {}, xpChanges = {};
        for (const [index, player] of people.entries()) {
            const owner = owners[index];
            const result = settleProfile(owner.data(), player, match, id, at, now, finished);
            tx.update(owner.ref, result.patch);
            claims[player.uid] = true;
            if (finished) xpChanges[player.uid] = result.xpChange;
        }
        const result = { status: finished ? 'finished' : 'expired', settledAt: now, claims, xpChanges };
        tx.update(ref, result);
        return { ...match, ...result };
    }, { maxAttempts: 3 });
}

function validateElement(value) {
    if (typeof value !== 'string' || !Object.hasOwn(PET_TEAM_ASSIST, value)) throw new HttpsError('invalid-argument', 'Chọn hộ mệnh hợp lệ.');
}

function teamTargetPhase(firstTeam, now) {
    return { status: 'team-target', firstTeam, phaseDeadline: now + 8000 };
}

function startTeamFight(match, id, now) {
    const firstUid = match.slots[match.firstTeam * 2];
    return { ...petBattleSimulation(match.players, firstUid, id, true), firstUid, status: 'fighting', startedAt: now };
}

function teamStake(value) {
    if (!Number.isSafeInteger(value) || value < 100 || value % 100 || value > Number.MAX_SAFE_INTEGER / 2) {
        throw new HttpsError('invalid-argument', 'Nhập mức cược từ 0,1 kg theo bước 0,1 kg.');
    }
    return value;
}

async function teamBattle(uid, data) {
    const { action } = data;
    if (action === 'list') {
        const rooms = await battles.where('mode', '==', 'teams')
            .select('mode', 'public', 'joined', 'challengerUid', 'names', 'status', 'createdMs', 'phaseDeadline', 'stakeGrams',
                'participantUids', 'inviteExpires', 'bots', 'slots').get();
        const now = Date.now();
        return { rooms: rooms.docs.map(doc => ({ id: doc.id, ...doc.data() }))
            .filter(room => room.mode === 'teams' && room.status === 'lobby' && room.phaseDeadline > now)
            .sort((a, b) => b.createdMs - a.createdMs).slice(0, 15) };
    }
    if (action === 'get') {
        const snapshot = await battles.doc(requireId(data.id)).get(), match = snapshot.data();
        if (match?.mode !== 'teams' || (match.status === 'lobby' && !match.public && !match.participantUids.includes(uid))) throw new HttpsError('not-found', 'Không tìm thấy phòng 2v2.');
        return { match: { id: snapshot.id, ...match }, serverNow: Date.now() };
    }
    if (action === 'advance') {
        const snapshot = await battles.doc(requireId(data.id)).get();
        if (snapshot.data()?.mode !== 'teams') throw new HttpsError('not-found', 'Không tìm thấy phòng 2v2.');
        return { match: { id: data.id, ...await settle(data.id, null, uid) } };
    }
    const ref = battles.doc(action === 'create' ? `team-${randomUUID()}` : requireId(data.id));
    return db.runTransaction(async tx => {
        const now = Date.now(), id = ref.id;
        if (action === 'create') {
            const guests = Array.isArray(data.guests) ? data.guests.map(requireId) : [];
            const participants = [uid, ...guests];
            if (participants.length > 50 || new Set(participants).size !== participants.length) {
                throw new HttpsError('invalid-argument', 'Danh sách mời không hợp lệ.');
            }
            const names = {};
            await Promise.all([uid, ...guests].map(async member => {
                const user = await firebaseAuth.getUser(member);
                names[member] = user.displayName || user.email?.split('@')[0] || 'Thành viên';
            }));
            const match = { mode: 'teams', public: true, challengerUid: uid, participantUids: participants, teamMembers: [uid],
                slots: [uid, null, null, null], openSeats: true, names,
                inviteExpires: Object.fromEntries(guests.map(member => [member, now + 60000])),
                joined: { [uid]: true }, ready: {}, captains: [null, null], swaps: {}, targets: {},
                stakeGrams: teamStake(data.stakeGrams), stakeXp: 1, cloudProfiles: data.cloudProfiles === true,
                status: 'lobby', createdMs: now, phaseDeadline: now + 600000, players: [], turns: [], rpsRound: 0 };
            const preview = await teamLobbyPreview(tx, match, uid, data.profileId, '', now);
            match.previews = preview ? { [uid]: preview } : {};
            tx.create(ref, match);
            return { match: { id, ...match } };
        }
        const match = (await tx.get(ref)).data();
        if (match?.mode !== 'teams') {
            throw new HttpsError('not-found', 'Không tìm thấy phòng 2v2.');
        }
        const previousStake = petTeamStakeGrams(match);
        if (action === 'cancel' && uid === match.challengerUid) {
            tx.delete(ref);
            return { match: null, deleted: true };
        }
        if (action === 'leave' && match.status === 'lobby') {
            if (uid === match.challengerUid) {
                tx.delete(ref);
                return { match: null, deleted: true };
            }
            const slot = match.slots.indexOf(uid);
            if (slot >= 0) match.slots[slot] = null;
            delete match.joined[uid];delete match.ready?.[uid];delete match.previews?.[uid];delete match.funded?.[uid];
            match.participantUids=(match.participantUids||[]).filter(member=>member!==uid);
            match.teamMembers=[...match.participantUids];
            match.captains=petTeamCaptains(match);
            if (petTeamStakeGrams(match) !== previousStake) match.ready = {};
            if (!Object.keys(match.joined).length) {
                tx.delete(ref);
                return { match: null, deleted: true };
            }
            tx.update(ref, match);
            return { match: { id, ...match } };
        }
        if (action === 'kick' && uid === match.challengerUid && match.status === 'lobby') {
            const target=requireId(data.member);
            if (!target || target === uid || !match.joined[target]) throw new HttpsError('failed-precondition','Người này không còn trong phòng.');
            const slot=match.slots.indexOf(target);
            if(slot>=0)match.slots[slot]=null;
            delete match.joined[target];delete match.ready?.[target];delete match.previews?.[target];delete match.funded?.[target];
            match.participantUids=(match.participantUids||[]).filter(member=>member!==target);
            match.teamMembers=[...match.participantUids];
            match.captains=petTeamCaptains(match);
            if (petTeamStakeGrams(match) !== previousStake) match.ready = {};
            tx.update(ref,match);
            return { match:{ id, ...match } };
        }
        const slot = petTeamOpenSlots(match).indexOf(uid), side = Math.floor(slot / 2);
        if (now >= match.phaseDeadline && match.status !== 'fighting') {
            throw new HttpsError('failed-precondition', 'Giai đoạn này đã kết thúc.');
        }
        if (match.status === 'lobby') {
            if (action === 'join') {
                if (match.joined[uid]) {
                    if (match.inviteExpires?.[uid]) {
                        match.inviteExpires[uid]=-match.inviteExpires[uid];
                        tx.update(ref,{inviteExpires:match.inviteExpires});
                    }
                    return { match: { id, ...match } };
                }
                if (!match.slots.includes(null)) throw new HttpsError('failed-precondition','Phòng đã đủ bốn người.');
                petTeamJoin(match, uid);
                if (match.inviteExpires?.[uid]) match.inviteExpires[uid]=-match.inviteExpires[uid];
                if (match.inviteExpires?.[uid]) match.inviteExpires[uid] = -match.inviteExpires[uid];
                const preview = await teamLobbyPreview(tx, match, uid, data.profileId, '', now);
                if (preview) match.previews = { ...match.previews, [uid]: preview };
            }
            else if (action === 'decline' && petTeamPendingInvite(match, uid, now)) {
                match.inviteExpires = { ...match.inviteExpires, [uid]: -(match.inviteExpires?.[uid] || 0) };
            }
            else if (!match.joined[uid]) throw new HttpsError('failed-precondition', 'Hãy mở lời mời vào phòng.');
            else if (action === 'bot-slot' && uid === match.challengerUid) petTeamToggleBot(match, data.index);
            else if (action === 'move-slot') petTeamMoveToOpenSlot(match, uid, data.index);
            else if (action === 'invite' && uid === match.challengerUid) {
                const member = requireId(data.member);
                const listed = match.participantUids.includes(member);
                if (member === uid || (!match.slots.includes(null) && !match.joined[member]) || now < petTeamInviteRetryAt(match, member)
                    || (!listed && match.participantUids.length >= 50)) {
                    throw new HttpsError('failed-precondition', 'Không thể gửi lời mời cho người này.');
                }
                const user = await firebaseAuth.getUser(member);
                if (!listed) match.participantUids.push(member);
                match.teamMembers = [...match.participantUids];
                match.names[member] = user.displayName || user.email?.split('@')[0] || 'Thành viên';
                match.inviteExpires = { ...match.inviteExpires, [member]: now + 60000 };
            }
            else if (action === 'stake' && uid === match.challengerUid) {
                const stake = teamStake(data.stakeGrams);
                if (stake !== match.stakeGrams) match.ready = {};
                match.stakeGrams = stake;
            } else if (action === 'captain' && match.slots.slice(side * 2, side * 2 + 2).includes(data.member) && match.joined[data.member]) {
                match.captains[side] = data.member;
            } else if (action === 'swap') {
                const other = data.member;
                if (other === uid || !match.slots.includes(other) || !match.joined[other]) {
                    throw new HttpsError('invalid-argument', 'Chọn người đã vào phòng để đổi chỗ.');
                }
                if (match.swaps[other] === uid) {
                    const otherSlot = match.slots.indexOf(other);
                    [match.slots[slot], match.slots[otherSlot]] = [other, uid];
                    delete match.ready[uid];
                    delete match.ready[other];
                    if (side !== Math.floor(otherSlot / 2)) match.captains = [null, null];
                    match.swaps = {};
                } else match.swaps[uid] = other;
            } else if (action === 'unready') delete match.ready[uid];
            else if (action === 'preview' && !match.ready[uid]) {
                const preview = await teamLobbyPreview(tx, match, uid, data.profileId, requireId(data.petId), now);
                if (!preview) throw new HttpsError('failed-precondition', 'Thú cưng chưa sẵn sàng.');
                match.previews = { ...match.previews, [uid]: preview };
            }
            else if (action === 'ready') {
                if (data.stakeGrams !== previousStake) throw new HttpsError('failed-precondition', 'Mức cược đã thay đổi.');
                if (typeof data.element !== 'string' || !Object.hasOwn(PET_TEAM_ASSIST, data.element)) {
                    throw new HttpsError('invalid-argument', 'Chọn thần thú hộ mệnh hợp lệ.');
                }
                const profileId = match.cloudProfiles ? uid : requireId(data.profileId);
                const profileRef = (match.cloudProfiles ? profiles : legacy).doc(profileId);
                const owner = (await tx.get(profileRef)).data();
                const { player } = teamFighter(owner, uid, profileId, requireId(data.petId), data.element, previousStake, now, data.stats);
                match.ready[uid] = { profileId, petId: data.petId, element: data.element, stats: player.stats };
                match.previews = { ...match.previews, [uid]: petTeamPreview(owner, data.petId, now, player.stats) };
            } else throw new HttpsError('invalid-argument', 'Thao tác phòng chờ không hợp lệ.');

            match.captains = petTeamCaptains(match);
            const stake = petTeamStakeGrams(match);
            if (stake !== previousStake) match.ready = {};
            if (match.status === 'lobby' && match.slots.every(member => member && (match.ready[member] || match.bots?.[member])) && match.captains.every(Boolean)) {
                const snapshots = await Promise.all(match.slots.map(member => match.bots?.[member] ? null :
                    tx.get((match.cloudProfiles ? profiles : legacy).doc(match.ready[member].profileId))));
                const invalid = [];
                const fighters = snapshots.map((snapshot, index) => {
                    if (!snapshot) return null;
                    const member = match.slots[index], { petId, element, stats } = match.ready[member];
                    try {
                        return teamFighter(snapshot.data(), member, snapshot.id, petId, element, stake, now, stats);
                    } catch {
                        invalid.push(member);
                        return null;
                    }
                });
                if (invalid.length) {
                    invalid.forEach(member => delete match.ready[member]);
                    match.notice = 'Một số thú cưng đã thay đổi trạng thái hoặc không đủ cân nặng. Hãy chọn lại và bấm Sẵn sàng.';
                } else {
                    match.stakeGrams = stake;
                    match.notice = '';
                    const people = fighters.map((fighter, index) => fighter ? { ...fighter.player, team: Math.floor(index / 2) } : null);
                    match.players = people.map((player, index) => player || petTeamBotFighter(match, index, people));
                    fighters.forEach((fighter, index) => {
                        if (!fighter) return;
                        const { player, pet } = fighter;
                        const snapshot = snapshots[index];
                        tx.update(snapshot.ref, { ...activityPatch(pet, now), petBattleLocks: {
                            ...snapshot.data().petBattleLocks, [id]: { petId: player.petId, stakeGrams: match.stakeGrams }
                        } });
                    });
                    Object.assign(match, { status: 'team-rps', phaseDeadline: now + 30000, rpsSubmitted: {} });
                }
            }
        } else if (match.status === 'team-rps' && action === 'rps' && match.captains[side] === uid) {
            if (data.round !== match.rpsRound) throw new HttpsError('failed-precondition', 'Lượt oẳn tù tì đã đổi.');
            petBattleRps(data.choice, data.choice);
            const privateRef = ref.collection('private').doc('rps');
            const choices = (await tx.get(privateRef)).data()?.choices || {};
            if (!choices[side]) {
                choices[side] = data.choice;
                if (match.bots?.[match.captains[1-side]]) choices[1-side] = ['rock', 'paper', 'scissors'][randomInt(3)];
                match.rpsSubmitted[uid] = true;
                if (choices[0] && choices[1]) {
                    const winner = petBattleRps(choices[0], choices[1]);
                    match.rpsResult = [choices[0], choices[1]];
                    tx.delete(privateRef);
                    if (winner === null && match.rpsRound === 0) {
                        Object.assign(match, { rpsRound: 1, rpsSubmitted: {}, phaseDeadline: now + 30000 });
                    } else Object.assign(match, teamTargetPhase(winner ?? randomInt(2), now));
                } else tx.set(privateRef, { choices });
            }
        } else throw new HttpsError('failed-precondition', 'Thao tác không phù hợp với giai đoạn hiện tại.');
        tx.update(ref, match);
        return { match: { id, ...match } };
    }, { maxAttempts: 3 });
}

async function teamLobbyPreview(tx, match, uid, suppliedProfileId, petId, now) {
    const profileId = match.cloudProfiles ? uid : suppliedProfileId;
    if (!profileId) return null;
    const owner = (await tx.get((match.cloudProfiles ? profiles : legacy).doc(requireId(profileId)))).data();
    if (owner?.uid !== uid || (petId && Object.values(owner.petBattleLocks || {}).some(lock => lock.petId === petId))) return null;
    return petTeamPreview(owner, petId, now);
}

function teamFighter(owner, uid, profileId, petId, element, stake, now, preparedStats) {
    if (owner?.uid !== uid || Object.keys(owner.petBattleLocks || {}).length >= 6) {
        throw new HttpsError('failed-precondition', 'Hồ sơ thú cưng chưa sẵn sàng.');
    }
    const record = attendancePetRecords(owner.attendancePet, now).find(pet => pet.id === petId);
    if (!record) throw new HttpsError('failed-precondition', 'Không tìm thấy thú cưng.');
    const budget = petBattleBudget(attendancePetView(record, now).level);
    const keys = ['attack', 'magic', 'defense', 'magicReduction', 'physicalReduction', 'dodge', 'luck', 'health'];
    const stats = preparedStats ?? owner.petBattleStatsByPet?.[petId] ?? Object.fromEntries(keys.map((key, index) =>
        [key, Math.floor(budget / keys.length) + Number(index < budget % keys.length)]));
    const player = petBattleFighter({ ...owner, displayName: owner.displayName || owner.name }, profileId, petId, stats, now, element);
    return { player, pet: petBattleChangeWeight(owner.attendancePet, petId, -stake, now) };
}

async function battle(uid, data) {
    const action = data.action;
    if (action === 'claim') return { match: { id: data.id, ...await settle(data.id, null, uid) } };
    const create = action === 'create';
    const ref = battles.doc(create ? `battle-${randomUUID()}` : requireId(data.id));
    return db.runTransaction(async tx => {
        const now = Date.now(), id = ref.id;
        let match, profilePatch = null;
        if (create) {
            const opponentUid = requireId(data.opponentUid), stake = data.stakeGrams;
            if (opponentUid === uid || !Number.isSafeInteger(stake) || stake < 100 || stake % 100) {
                throw new HttpsError('invalid-argument', 'Chọn đối thủ khác và nhập kg cược theo bước 0,1 kg.');
            }
            validateElement(data.element);
            const owner = (await tx.get(profiles.doc(uid))).data();
            if (!owner || Object.keys(owner.petBattleLocks || {}).length >= 6) throw new HttpsError('failed-precondition', 'Hãy hoàn tất các trận đang giữ cược.');
            const player = petBattleFighter({ ...owner, displayName: owner.name }, uid, requireId(data.petId), data.stats, now, data.element);
            const pet = petBattleChangeWeight(owner.attendancePet, player.petId, -stake, now);
            profilePatch = { ...activityPatch(pet, now), petBattleStatsByPet:{...(owner.petBattleStatsByPet||{}),[player.petId]:player.stats}, petBattleLocks: { ...owner.petBattleLocks,
                [id]: { petId: player.petId, stakeGrams: stake } } };
            match = { version: 1, roomFlow: true, challengerUid: uid, opponentUid, participantUids: [uid, opponentUid],
                players: [player], stakeGrams: stake, stakeXp: 1, status: 'invited', createdMs: now,
                expiresAt: now + 600000, ready: {}, claims: {}, turns: [], maxHp: [], winnerUid: null, startedAt: null };
            tx.create(ref, match);
        } else {
            match = (await tx.get(ref)).data();
            if (!match?.participantUids.includes(uid)) throw new HttpsError('not-found', 'Không tìm thấy phòng đấu.');
            const waiting = match.status === 'invited' && now < match.expiresAt;
            if (action === 'join') {
                if (uid !== match.opponentUid) throw new HttpsError('permission-denied', 'Bạn không được mời vào phòng này.');
                if (match.guestJoined || match.players.some(player => player.uid === uid)) return { match: { id, ...match } };
                if (!waiting) throw new HttpsError('failed-precondition', 'Phòng không còn mở.');
                match = { ...match, guestJoined: true };
            } else if (action === 'accept') {
                if (!waiting || uid !== match.opponentUid) throw new HttpsError('failed-precondition', 'Lời mời không còn hiệu lực.');
                validateElement(data.element);
                const [host, guest] = await Promise.all([tx.get(profiles.doc(match.challengerUid)), tx.get(profiles.doc(uid))]);
                const owner = guest.data(), challenger = host.data(), hostPetId = match.players[0].petId;
                reservedProfile(challenger, match.players[0], match, id);
                const hostPet = attendancePetRecords(challenger.attendancePet, now).find(pet => pet.id === hostPetId);
                if (!owner || !hostPet || attendancePetView(hostPet, now).dead ||
                    Object.keys(owner.petBattleLocks || {}).length >= 6) throw new HttpsError('failed-precondition', 'Thú cưng chưa sẵn sàng.');
                const player = petBattleFighter({ ...owner, displayName: owner.name }, uid, requireId(data.petId), data.stats, now, data.element);
                const pet = petBattleChangeWeight(owner.attendancePet, player.petId, -match.stakeGrams, now);
                profilePatch = { ...activityPatch(pet, now), petBattleStatsByPet:{...(owner.petBattleStatsByPet||{}),[player.petId]:player.stats}, petBattleLocks: { ...owner.petBattleLocks,
                    [id]: { petId: player.petId, stakeGrams: match.stakeGrams } } };
                match = { ...match, players: [...match.players, player], guestJoined: true, status: 'ready', readyDeadline: now + 120000,
                    ready: { ...match.ready, ...(data.readyOnAccept === true ? { [uid]: true } : {}) } };
            } else if (action === 'ready') {
                if (match.ready?.[uid]) return { match: { id, ...match } };
                const hostWaiting = waiting && match.roomFlow && uid === match.challengerUid;
                if (!hostWaiting && (match.status !== 'ready' || now >= match.readyDeadline)) throw new HttpsError('failed-precondition', 'Phòng đã hết thời gian sẵn sàng.');
                match.ready = { ...match.ready, [uid]: true };
            } else if (action === 'cancel' || action === 'reject') {
                if (!waiting || uid !== (action === 'cancel' ? match.challengerUid : match.opponentUid)) {
                    throw new HttpsError('failed-precondition', 'Lời mời không còn hiệu lực.');
                }
                const owner = await tx.get(profiles.doc(match.challengerUid));
                const result = settleProfile(owner.data(), match.players[0], match, id, now, now, false);
                tx.update(owner.ref, result.patch);
                if (action === 'cancel') profilePatch = result.patch;
                match = { ...match, status: action === 'cancel' ? 'cancelled' : 'rejected',
                    claims: { [match.challengerUid]: true }, settledAt: now };
            } else throw new HttpsError('invalid-argument', 'Thao tác phòng đấu không hợp lệ.');
            if (match.status === 'ready' && match.participantUids.every(member => match.ready?.[member])) {
                const firstUid = match.participantUids[randomInt(2)];
                match = { ...match, ...petBattleSimulation(match.players, firstUid, id, true), status: 'fighting', firstUid, startedAt: now };
            }
            tx.update(ref, match);
        }
        if (profilePatch && action !== 'cancel') tx.update(profiles.doc(uid), profilePatch);
        return { match: { id, ...match }, patch: profilePatch || {} };
    }, { maxAttempts: 3 });
}

async function botBattle(uid, data) {
    if (data.action === 'start') {
        const difficulty = PET_BOT_DIFFICULTIES.includes(data.difficulty) ? data.difficulty : 'easy';
        validateElement(data.element);
        const id = `bot-${randomUUID()}`, ref = profiles.doc(uid), matchRef = battles.doc(id);
        let match, usage;
        await db.runTransaction(async tx => {
            const snapshot = await tx.get(ref), profile = snapshot.data(), now = Date.now();
            if (!profile) throw new HttpsError('failed-precondition', 'Chưa mở hồ sơ thú cưng.');
            usage = petBotBattleUsage(profile, now);
            if (!petBotSpendTurn(usage, difficulty, now)) throw new HttpsError('failed-precondition', 'Đã hết lượt Bot ở độ khó này. Chờ hồi lượt rồi thử lại.');
            const player = petBattleFighter({ ...profile, displayName: profile.name }, uid,
                requireId(data.petId), data.stats, now, data.element);
            const bot = makePetBattleBot(player.appearance.level, difficulty),stake=bot.stakeGrams;
            petBattleChangeWeight(profile.attendancePet, player.petId, -stake, now);
            const players = [player, { ...bot, uid: 'workpic-bot' }];
            const firstUid = uid;
            match = { id, bot: true, botDifficulty: difficulty, rewardMultiplier: 1,
                participantUids: [uid], players, stakeGrams: stake, stakeXp: 1,
                status: 'fighting', createdMs: now, startedAt: now, firstUid, claims: {},
                ...petBattleSimulation(players, firstUid, id, true) };
            tx.create(matchRef, match);
            tx.update(ref,{petBotDailyBattles:usage,petBattleStatsByPet:{...(profile.petBattleStatsByPet||{}),[player.petId]:player.stats}});
        }, { maxAttempts: 2 });
        const { turns, maxHp, winnerUid, ...publicMatch } = match;
        return { match: publicMatch, patch: { petBotDailyBattles: usage } };
    }

    if (data.action !== 'claim') throw new HttpsError('invalid-argument', 'Thao tác trận Bot không hợp lệ.');
    const id = requireId(data.id), matchRef = battles.doc(id), profileRef = profiles.doc(uid);
    return db.runTransaction(async tx => {
        const [matchSnapshot, profileSnapshot] = await Promise.all([tx.get(matchRef), tx.get(profileRef)]);
        const match = matchSnapshot.data(), profile = profileSnapshot.data(), now = Date.now();
        if (!match?.bot || !match.participantUids?.includes(uid) || !profile) {
            throw new HttpsError('not-found', 'Không tìm thấy trận Bot.');
        }
        if (match.claims?.[uid]) return { match, patch: {} };
        const at = deadline(match);
        if (match.status !== 'fighting' || !at || now < at) {
            throw new HttpsError('failed-precondition', 'Trận Bot chưa kết thúc.');
        }
        const player = match.players.find(item => item.uid === uid);
        if (!player) throw new HttpsError('failed-precondition', 'Không tìm thấy thú cưng trong trận.');
        const currentPlayer = petBattleFighter({ ...profile, displayName: profile.name }, uid,
            player.petId, player.stats, now, player.element);
        if (currentPlayer.appearance.level !== player.appearance.level) {
            throw new HttpsError('failed-precondition', 'Cấp thú cưng đã thay đổi trong trận.');
        }
        const won = match.winnerUid === uid;
        const multiplier = Math.max(1, Math.min(2, Number(match.rewardMultiplier) || 1));
        const weightDelta = match.winnerUid ? won ? match.stakeGrams * multiplier : -match.stakeGrams : 0;
        let pet = weightDelta ? petBattleChangeWeight(profile.attendancePet, player.petId, weightDelta, now) : profile.attendancePet;
        const xpDelta = match.winnerUid ? won ? match.stakeXp * multiplier : -match.stakeXp : 0;
        const xp = petBattleSettleXp(pet, player.petId, xpDelta, now);
        pet = xp.pet;
        const locks = { ...profile.petBattleLocks };
        delete locks[id];
        const result = { ...match, status: 'finished', settledAt: now,
            claims: { ...match.claims, [uid]: true }, xpChanges: { [uid]: xp.change } };
        const patch = { ...activityPatch(pet, now), petBattleLocks: locks };
        tx.update(profileRef, patch);
        tx.update(matchRef, { status: result.status, settledAt: now, claims: result.claims, xpChanges: result.xpChanges });
        return { match: result, patch };
    }, { maxAttempts: 3 });
}

async function ranking(data) {
    const branch = data.branch || 'all', offset = Number(data.offset || 0);
    const mode=data.mode||'level';
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        (branch !== 'all' && branch !== 'base' && !Object.hasOwn(ATTENDANCE_PET_BRANCHES, branch)) ||
        !['level','power'].includes(mode)) {
        throw new HttpsError('invalid-argument', 'Trang xếp hạng không hợp lệ.');
    }
    const now = Date.now();
    if (!rankingCache || now >= rankingCache.until) {
        const pending = profiles.where('activityAt', '>', now - week).select('uid', 'name', 'attendancePet','petBattleStatsByPet').get()
            .then(snapshot => snapshot.docs.map(doc => {
                const { uid, name, attendancePet,petBattleStatsByPet } = doc.data();
                return { id: doc.id, uid, displayName: name, attendancePet,petBattleStatsByPet };
            }));
        const cache = { until: now + 60000, pending };
        rankingCache = cache;
        pending.catch(() => { if (rankingCache === cache) rankingCache = undefined; });
    }
    const rows = buildPetComparison(await rankingCache.pending, now, branch,mode);
    return { rows: rows.slice(offset, offset + pageSize).map(({ battleHistory, ...row }) => row),
        nextOffset: offset + pageSize < rows.length ? offset + pageSize : null };
}

export const workpicPets = onCall({ region, maxInstances: 3 }, async request => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError('unauthenticated', 'Hãy đăng nhập.');
    const data = request.data || {};
    try {
        if (data.kind === 'open') return await openProfile(uid);
        if (data.kind === 'ranking') return await ranking(data);
        if (data.kind === 'history') {
            const petId = requireId(data.petId);
            const owner = await profiles.doc(requireId(data.uid)).get();
            const pet = owner.exists && attendancePetRecords(owner.data().attendancePet).find(item => item.id === petId);
            return { entries: Array.isArray(pet?.battleHistory) ? pet.battleHistory.slice(0, 30) : [] };
        }
        if (data.kind === 'bot') return await botBattle(uid, data);
        if (data.kind === 'battle') return await battle(uid, data);
        if (data.kind === 'teams') return await teamBattle(uid, data);
        if (data.kind === 'care') return await care(uid, data, false);
        if (data.kind === 'admin-open' || data.kind === 'admin-care') {
            if (uid !== adminUid.value()) throw new HttpsError('permission-denied', 'Chỉ quản trị viên thú cưng có quyền thao tác.');
            const target = requireId(data.uid);
            return data.kind === 'admin-open' ? await openProfile(target) : await care(target, data, true);
        }
        throw new HttpsError('invalid-argument', 'Yêu cầu không hợp lệ.');
    } catch (error) {
        if (error instanceof HttpsError) throw error;
        if (error.code === 8 || error.code === 'resource-exhausted') throw new HttpsError('resource-exhausted', 'Firestore đang giới hạn yêu cầu.');
        if (error.code) throw error;
        throw new HttpsError('failed-precondition', error.message);
    }
});

const workpicAdminEmail = 'chauchikil01@gmail.com';

function requireWorkpicAdmin(request) {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Hãy đăng nhập.');
    if (request.auth.token.email?.toLowerCase() !== workpicAdminEmail) {
        throw new HttpsError('permission-denied', 'Bạn không có quyền sử dụng trung tâm điều khiển.');
    }
}

async function deleteMatchingDocuments(collectionName, field, value) {
    const snapshot = await db.collection(collectionName).where(field, '==', value).get();
    for (let offset = 0; offset < snapshot.docs.length; offset += 400) {
        const batch = db.batch();
        snapshot.docs.slice(offset, offset + 400).forEach(document => batch.delete(document.ref));
        await batch.commit();
    }
}

async function listWorkpicAdminUsers() {
    const profileSnapshot = await legacy.get();
    const profilesByUid = new Map();
    [...profileSnapshot.docs]
        .sort((a, b) => String(a.data().updatedAt || a.data().createdAt || '').localeCompare(String(b.data().updatedAt || b.data().createdAt || '')))
        .forEach(document => {
            const profile = document.data();
            if (typeof profile.uid === 'string' && profile.uid) profilesByUid.set(profile.uid, profile);
        });

    const users = [];
    let pageToken;
    do {
        const page = await firebaseAuth.listUsers(1000, pageToken);
        for (const account of page.users) {
            const profile = profilesByUid.get(account.uid) || {};
            users.push({
                uid: account.uid,
                email: account.email || profile.email || '',
                displayName: profile.displayName || account.displayName || account.email?.split('@')[0] || '',
                department: profile.department || '',
                workShift: profile.workShift === 'night' ? 'night' : 'day',
                disabled: account.disabled
            });
        }
        pageToken = page.pageToken;
    } while (pageToken);
    users.sort((a, b) => (a.displayName || a.email).localeCompare(b.displayName || b.email, 'vi'));
    return users;
}

async function updateWorkpicAdminUser(request) {
    const uid = requireId(request.data?.uid);
    const displayName = typeof request.data?.displayName === 'string' ? request.data.displayName.trim() : '';
    const email = typeof request.data?.email === 'string' ? request.data.email.trim().toLowerCase() : '';
    const department = typeof request.data?.department === 'string' ? request.data.department.trim() : '';
    const workShift = request.data?.workShift;
    if (!displayName || displayName.length > 120 || !email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        || department.length > 80 || !['day', 'night'].includes(workShift)) {
        throw new HttpsError('invalid-argument', 'Thông tin tài khoản không hợp lệ.');
    }

    await firebaseAuth.updateUser(uid, { displayName, email });
    const profiles = await legacy.where('uid', '==', uid).get();
    const profileData = { uid, displayName, email, department, workShift, updatedAt: new Date().toISOString() };
    if (profiles.empty) {
        await legacy.doc(uid).set(profileData);
    } else {
        for (let offset = 0; offset < profiles.docs.length; offset += 400) {
            const batch = db.batch();
            profiles.docs.slice(offset, offset + 400).forEach(document => batch.update(document.ref, profileData));
            await batch.commit();
        }
    }
    return { uid, displayName, email, department, workShift };
}

async function deleteWorkpicAdminUser(request) {
    const uid = requireId(request.data?.uid);
    if (uid === request.auth.uid) throw new HttpsError('failed-precondition', 'Không thể xóa tài khoản đang sử dụng.');
    try {
        await firebaseAuth.getUser(uid);
    } catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
    }

    await deleteMatchingDocuments('users', 'uid', uid);
    await deleteMatchingDocuments('jobs', 'ownerId', uid);
    await deleteMatchingDocuments('quickJobs', 'createdBy', uid);
    await deleteMatchingDocuments('notifications', 'userId', uid);
    await deleteMatchingDocuments('dayOffs', 'userId', uid);
    await deleteMatchingDocuments('jobDayOverrides', 'userId', uid);
    await deleteMatchingDocuments('transferRequests', 'fromUid', uid);
    await deleteMatchingDocuments('transferRequests', 'toUid', uid);
    await deleteMatchingDocuments('quickJobTransferRequests', 'fromUid', uid);
    await deleteMatchingDocuments('quickJobTransferRequests', 'toUid', uid);
    await Promise.all([db.collection('petProfiles').doc(uid).delete(), db.collection('userDirectory').doc(uid).delete()]);
    try {
        await firebaseAuth.deleteUser(uid);
    } catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
    }
    return { uid };
}

async function listWorkpicAdminJobs(collectionName) {
    if (!['jobs', 'quickJobs'].includes(collectionName)) throw new HttpsError('invalid-argument', 'Loại job không hợp lệ.');
    const snapshot = await db.collection(collectionName).get();
    return snapshot.docs.map(document => {
        const data = document.data();
        const createdAt = typeof data.createdAt === 'number' ? data.createdAt
            : typeof data.createdAt?.toMillis === 'function' ? data.createdAt.toMillis()
                : Date.parse(data.createdAt || '') || 0;
        return {
            id: document.id,
            collection: collectionName,
            title: String(data.title || data.content || data.name || 'Job không có tiêu đề').slice(0, 180),
            owner: String(data.ownerId || data.createdBy || data.assigneeUid || ''),
            createdAt
        };
    }).sort((a, b) => b.createdAt - a.createdAt);
}

export const workpicAdminControl = onCall({
    region,
    maxInstances: 3,
    cors: ['https://chaukil.github.io', /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/]
}, async request => {
    requireWorkpicAdmin(request);
    const data = request.data || {};
    if (data.action === 'list-users') return { users: await listWorkpicAdminUsers() };
    if (data.action === 'update-user') return updateWorkpicAdminUser(request);
    if (data.action === 'delete-user') return deleteWorkpicAdminUser(request);
    if (data.action === 'list-jobs') return { jobs: await listWorkpicAdminJobs(data.collection) };
    if (data.action === 'delete-job') {
        const collectionName = data.collection;
        if (!['jobs', 'quickJobs'].includes(collectionName)) throw new HttpsError('invalid-argument', 'Loại job không hợp lệ.');
        const jobRef = db.collection(collectionName).doc(requireId(data.id));
        const job = await jobRef.get();
        if (!job.exists) throw new HttpsError('not-found', 'Không tìm thấy job cần xóa.');
        await jobRef.delete();
        return { id: jobRef.id, collection: collectionName };
    }
    throw new HttpsError('invalid-argument', 'Thao tác trung tâm điều khiển không hợp lệ.');
});

export const syncWorkpicUserDirectory = onDocumentWritten({ region, document: 'users/{profileId}' }, async event => {
    const uid = event.data?.after.data()?.uid || event.data?.before.data()?.uid;
    if (typeof uid !== 'string' || !uid) return;
    const snapshot = await legacy.where('uid', '==', uid).get();
    if (snapshot.empty) {
        await directory.doc(uid).delete();
        return;
    }
    const latest = [...snapshot.docs].sort((a, b) =>
        String(b.data().updatedAt || b.data().createdAt || '').localeCompare(String(a.data().updatedAt || a.data().createdAt || ''))
    )[0].data();
    await directory.doc(uid).set(userDirectoryEntry(latest));
});

export const queueWorkpicPetDeadline = onDocumentWritten({ region, document: 'petCloudBattles/{id}', retry: true }, async event => {
    const after = event.data?.after.data();
    if (!after || after.bot) return;
    const at = deadline(after), before = event.data.before.data();
    if (!at || (before && deadline(before) === at)) return;
    const id = event.params.id;
    const taskId = createHash('sha256').update(`${id}:${at}`).digest('hex');
    try {
        await getFunctions().taskQueue(`locations/${region}/functions/settleWorkpicPetDeadline`).enqueue(
            { id, at }, { id: taskId, scheduleTime: new Date(Math.max(Date.now(), at)) }
        );
    } catch (error) {
        if (error.code !== 'functions/task-already-exists') throw error;
    }
});

export const settleWorkpicPetDeadline = onTaskDispatched({ region,
    retryConfig: { maxAttempts: 8, minBackoffSeconds: 10 },
    rateLimits: { maxConcurrentDispatches: 5 }
}, async request => {
    await settle(request.data.id, request.data.at);
});

if (process.argv.includes('--sync-user-directory')) {
    if (!process.env.GOOGLE_CLOUD_PROJECT) throw new Error('Set GOOGLE_CLOUD_PROJECT before syncing the user directory.');
    const byUid = new Map();
    let cursor;
    for (;;) {
        let query = legacy.orderBy(FieldPath.documentId()).limit(400);
        if (cursor) query = query.startAfter(cursor);
        const page = await query.get();
        for (const doc of page.docs) {
            const profile = doc.data();
            if (!profile.uid) continue;
            const previous = byUid.get(profile.uid);
            const stamp = String(profile.updatedAt || profile.createdAt || '');
            if (!previous || stamp >= previous.stamp) byUid.set(profile.uid, { profile, stamp });
        }
        cursor = page.docs.at(-1);
        if (page.size < 400) break;
    }
    const rows = [...byUid.values()];
    for (let index = 0; index < rows.length; index += 400) {
        const batch = db.batch();
        rows.slice(index, index + 400).forEach(({ profile }) => {
            batch.set(directory.doc(profile.uid), userDirectoryEntry(profile));
        });
        await batch.commit();
    }
    console.log(`User directory synced: ${rows.length} members.`);
}

if (process.argv.includes('--migrate-existing-pets')) {
    if (!process.env.GOOGLE_CLOUD_PROJECT) throw new Error('Set GOOGLE_CLOUD_PROJECT before migrating.');
    let cursor, migrated = 0, skipped = 0;
    const seen = new Set();
    for (;;) {
        let query = legacy.orderBy(FieldPath.documentId()).limit(100);
        if (cursor) query = query.startAfter(cursor);
        const page = await query.get();
        if (page.empty) break;
        for (const doc of page.docs) {
            const profile = doc.data();
            if (!profile.uid || !profile.attendancePet || seen.has(profile.uid)) continue;
            seen.add(profile.uid);
            try {
                await openProfile(profile.uid);
                migrated++;
            } catch (error) {
                if (!(error instanceof HttpsError) || error.code !== 'failed-precondition') throw error;
                skipped++;
            }
        }
        cursor = page.docs.at(-1);
        if (page.size < 100) break;
    }
    console.log(`Pet profiles available: ${migrated}. Pending legacy settlements: ${skipped}.`);
}
