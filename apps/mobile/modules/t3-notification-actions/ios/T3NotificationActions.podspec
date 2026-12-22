Pod::Spec.new do |s|
  s.name           = 'T3NotificationActions'
  s.version        = '1.0.0'
  s.summary        = 'Notification buttons that act without opening T3 Code.'
  s.description    = 'Registers notification categories and sends their actions to the push service.'
  s.author         = 'T3 Tools'
  s.homepage       = 'https://t3tools.com'
  s.platforms      = {
    :ios => '18.0',
  }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoNotifications'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }
  s.source_files = '**/*.{h,m,mm,swift,hpp,cpp}'
end
