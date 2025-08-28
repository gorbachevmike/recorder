type TTypeWebRTCMessage =
  | 'get-rtp-capabilities'
  | 'create-send-transport'
  | 'connect-transport'
  | 'produce-audio';

export interface IWebRTCMessage<T = any> {
  id: string;
  type: TTypeWebRTCMessage;
  data: T;
}
