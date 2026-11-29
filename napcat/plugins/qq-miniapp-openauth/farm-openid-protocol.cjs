'use strict';

const FARM_FRIEND_OPENID_COMMAND = 'LightAppSvc.mini_app_cloudstorage.GetFriendCloudStorage';
const DEFAULT_KEY_LIST = ['score'];

function encodeVarint(value) {
  let current = BigInt(value);
  if (current < 0n) throw new RangeError('protobuf varint cannot be negative');
  const bytes = [];
  do {
    let byte = Number(current & 0x7fn);
    current >>= 7n;
    if (current !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (current !== 0n);
  return Buffer.from(bytes);
}

function encodeLengthDelimited(fieldNumber, value) {
  const body = Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8');
  return Buffer.concat([
    encodeVarint((BigInt(fieldNumber) << 3n) | 2n),
    encodeVarint(body.length),
    body,
  ]);
}

function encodeFarmFriendOpenIdRequest(appId, keyList = DEFAULT_KEY_LIST) {
  const inner = Buffer.concat([
    encodeLengthDelimited(2, String(appId)),
    ...keyList.map(key => encodeLengthDelimited(3, String(key))),
  ]);
  return encodeLengthDelimited(4, inner);
}

function readVarint(buffer, offset) {
  let value = 0n;
  let shift = 0n;
  let cursor = offset;
  while (cursor < buffer.length) {
    const byte = BigInt(buffer[cursor]);
    cursor += 1;
    value |= (byte & 0x7fn) << shift;
    if ((byte & 0x80n) === 0n) return { value, offset: cursor };
    shift += 7n;
    if (shift > 63n) throw new Error('protobuf varint is too large');
  }
  throw new Error('truncated protobuf varint');
}

function decodeFields(buffer) {
  const fields = [];
  let offset = 0;
  while (offset < buffer.length) {
    const tag = readVarint(buffer, offset);
    offset = tag.offset;
    const fieldNumber = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 0x07n);
    if (fieldNumber <= 0) throw new Error('invalid protobuf field number');

    if (wireType === 0) {
      const decoded = readVarint(buffer, offset);
      offset = decoded.offset;
      fields.push({ fieldNumber, wireType, value: decoded.value });
      continue;
    }
    if (wireType === 1 || wireType === 5) {
      const byteLength = wireType === 1 ? 8 : 4;
      if (offset + byteLength > buffer.length) throw new Error('truncated protobuf fixed field');
      fields.push({ fieldNumber, wireType, bytes: buffer.subarray(offset, offset + byteLength) });
      offset += byteLength;
      continue;
    }
    if (wireType === 2) {
      const length = readVarint(buffer, offset);
      offset = length.offset;
      const byteLength = Number(length.value);
      if (!Number.isSafeInteger(byteLength) || offset + byteLength > buffer.length) {
        throw new Error('truncated protobuf length-delimited field');
      }
      fields.push({ fieldNumber, wireType, bytes: buffer.subarray(offset, offset + byteLength) });
      offset += byteLength;
      continue;
    }
    throw new Error(`unsupported protobuf wire type ${wireType}`);
  }
  return fields;
}

function firstBytes(fields, fieldNumber) {
  return fields.find(field => field.fieldNumber === fieldNumber && field.wireType === 2)?.bytes;
}

function decodeFarmFriendOpenIdResponse(value) {
  const response = Buffer.isBuffer(value) ? value : Buffer.from(String(value || ''), 'hex');
  if (response.length === 0) throw new Error('QQ open-data response is empty');

  const outerFields = decodeFields(response);
  const retCodeField = outerFields.find(field => field.fieldNumber === 2 && field.wireType === 0);
  const retCode = retCodeField ? Number(retCodeField.value) : 0;
  const errorMessage = firstBytes(outerFields, 3)?.toString('utf8') || '';
  if (retCode !== 0) throw new Error(errorMessage || `QQ open-data returned code ${retCode}`);

  const payload = firstBytes(outerFields, 4);
  if (!payload) throw new Error('QQ open-data response is missing the friend payload');

  const users = [];
  for (const field of decodeFields(payload)) {
    if (field.fieldNumber !== 2 || field.wireType !== 2) continue;
    const userFields = decodeFields(field.bytes);
    const openId = firstBytes(userFields, 3)?.toString('utf8').trim() || '';
    users.push({ openId });
  }

  const normalizedOpenIds = users.map(user => user.openId.toUpperCase());
  const openIds = Array.from(new Set(
    normalizedOpenIds.filter(openId => /^[A-F0-9]{32}$/.test(openId)),
  ));
  return {
    openIds,
    userCount: users.length,
    invalidCount: normalizedOpenIds.filter(openId => !/^[A-F0-9]{32}$/.test(openId)).length,
    responseBytes: response.length,
    payloadBytes: payload.length,
  };
}

module.exports = {
  DEFAULT_KEY_LIST,
  FARM_FRIEND_OPENID_COMMAND,
  decodeFarmFriendOpenIdResponse,
  encodeFarmFriendOpenIdRequest,
};
