// Candidate copy. Publishing and approving a new effective date are external release steps.
export const CONTACT_EMAIL = 'studioroomcode@gmail.com';
export const POLICY_DATE = '2026-10-30';

export const privacy = {
  ko: [
    ['카메라와 기록', '카메라 영상은 기기에서 분석합니다. 사진과 메모는 앱 전용 저장소에 보관하며 AI가 찾은 부분의 작은 확대 사진도 저장할 수 있습니다. 개인 전용 기록은 공개하거나 편지에 첨부할 수 없습니다. 기기에서 기록을 삭제해도 내보낸 파일과 이미 보낸 편지는 남습니다.'],
    ['위치', '위치 저장을 켜면 새 사진에 좌표와 장소를 저장합니다. Apple 또는 Google의 주소 변환 서비스가 좌표를 처리할 수 있습니다. 주소를 표시하거나 기기에서 지도를 여는 데 쓰는 좌표는 공개 동의와 별개입니다.'],
    ['행운 지도', 'AI 확인 기록을 직접 한 번 공개하거나 이후 새 기록의 자동 공개를 별도로 켤 수 있습니다. 기본은 꺼짐입니다. 공개하면 정확한 좌표, 지역명, 발견 시각, 가능한 경우 확대 사진이 Supabase에 저장되고 Google 지도에서 모두에게 보입니다. 자동 공개를 꺼도 이전 핀은 남습니다.'],
    ['지도에서 내리기', '상세에서 핀을 내리거나 설정에서 계정의 핀을 모두 내릴 수 있습니다. 전체 삭제는 자동 공개도 끕니다. 연결 실패 시 삭제 요청은 이 기기에 남고 완료 전까지 핀이 보일 수 있습니다. 앱 삭제 전에 원래 계정으로 연결해 상태를 확인하세요. 사진 주소와 캐시는 남을 수 있고 신고, 편지, 분류 미확인 파일은 별도 보관될 수 있습니다.'],
    ['익명 계정과 행운 편지', '우체통과 지도에는 익명 계정을 사용합니다. Supabase에 익명 ID, 언어, 시간대, 마지막 접속, 발송·삭제 작업 ID와 처리 결과를 저장합니다. 낯선 사람에게 보내는 편지에는 정해진 문구·카드·별명 번호와 가능한 경우 확대 사진이 포함됩니다. 전달하면 사진이 이어집니다. 새 편지와 감사 스티커에는 기기 위치나 도시를 추가하지 않습니다. 과거 여정의 도시와 대략적 위치는 남을 수 있습니다. 원본과 메모는 전송하지 않습니다.'],
    ['신고와 알림', '부적절한 사진이나 편지를 신고하면 익명 식별자와 신고 내역을 저장합니다. 차단·숨김 후에도 검토용 사진은 보관할 수 있습니다. 알림을 허용하면 푸시 토큰을 저장하고 Expo와 Apple 또는 Google을 통해 알림을 보냅니다.'],
    ['친구 공유 및 백업', '친구에게 직접 공유하면 선택한 사진과 문구를 다른 앱에서 처리합니다. 백업은 암호화되지 않은 사진·메모·위치·기록 파일입니다. 안전한 장소에만 보관하세요. 복원은 현재 기록을 교체하며 공개 핀, 계정, 대기 요청은 이전하지 않습니다. 이전 형식의 인증 정보도 사용하지 않습니다.'],
    ['문의', `계정 이전은 지원하지 않습니다. 기존 기기에서 관리하세요. 기기 분실 또는 삭제 관련 문의는 ${CONTACT_EMAIL}로 보내세요. 백업이나 인증 정보는 보내지 마세요.`],
  ],
  en: [
    ['Camera and records', 'The app analyzes the camera feed on your device. Photos, notes and available AI close-ups are saved in app storage. Private records cannot be published or attached to letters. Deleting local records leaves exported files and sent mail intact.'],
    ['Location', 'If enabled, location saving adds coordinates and place names to new photos. Apple or Google may process coordinates to look up addresses. Saving a place and opening a map on your device are separate from publishing it.'],
    ['Lucky Map', 'You can publish one AI-confirmed find or separately opt in to automatic sharing of new finds. Automatic sharing starts off. Publishing stores exact coordinates, area, discovery time and any close-up on Supabase and makes them visible to everyone on Google Maps in the app. Turning automatic sharing off keeps existing pins.'],
    ['Removing pins', 'Remove a pin from its record or all account pins from Settings. Removing all also stops automatic sharing. Failed requests stay queued on this device. Pins may remain visible until confirmed. Reconnect with the original account before uninstalling. Photo URLs and caches may persist. Reported, letter and unclassified files may be retained separately.'],
    ['Anonymous account and letters', 'Mail and maps use an anonymous account. Supabase stores the anonymous ID, language, time zone, last activity, operation IDs and receipts. Letters to strangers contain preset message, card and nickname numbers and any available close-up. Relays carry the photo forward. New letters and thanks add no city or device location. Older journeys may retain cities and approximate locations. Originals and notes are excluded.'],
    ['Reports and push', 'Reports include anonymous identifiers. We may keep reported photos for review after hiding them or blocking a sender. If enabled, we store your push token and deliver notifications via Expo and Apple or Google.'],
    ['Friends and backup', 'Your chosen app handles photos and text you share with friends. Backups are unencrypted files containing photos, notes, locations and records. Store them securely. Restoring replaces local records. It does not transfer public pins, pending operations or accounts. Legacy credentials are ignored.'],
    ['Contact', `Account transfer is unavailable. Use your original device. For lost devices or removal requests contact ${CONTACT_EMAIL}. Never send a backup or credentials.`],
  ],
} as const;
