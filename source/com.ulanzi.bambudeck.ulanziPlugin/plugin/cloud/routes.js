const endpoints = Object.freeze({
  cn: { api: 'api.bambulab.cn', site: 'bambulab.cn', mqtt: 'cn.mqtt.bambulab.com' },
  international: { api: 'api.bambulab.com', site: 'bambulab.com', mqtt: 'us.mqtt.bambulab.com' }
});

const cloudRoutes = Object.freeze({
  sendEmail: ['POST', 'api', '/v1/user-service/user/sendemail/code'],
  signIn: ['POST', 'api', '/v1/user-service/user/login'],
  verifyCode: ['POST', 'api', '/v1/user-service/user/login'],
  prepareTotp: ['GET', 'site', '/api/csrf'],
  verifyTotp: ['POST', 'site', '/api/sign-in/tfa'],
  validateToken: ['GET', 'api', '/v1/design-user-service/my/preference'],
  deviceList: ['GET', 'site', '/api/v1/iot-service/api/user/bind'],
  resolveUser: ['GET', 'api', '/v1/user-service/my/profile']
});

export const isRegion = (region) => Object.hasOwn(endpoints, region);
export const brokerFor = (region) => isRegion(region) ? endpoints[region].mqtt : undefined;
export const cloudMqttPort = 8883;

export function routeFor(region, stage) {
  if (!isRegion(region) || !Object.hasOwn(cloudRoutes, stage)) return null;
  let [method, origin, path] = cloudRoutes[stage];
  if (stage === 'deviceList' && region === 'cn') {
    origin = 'api';
    path = '/v1/iot-service/api/user/bind';
  }
  return { method, host: endpoints[region][origin], path };
}
