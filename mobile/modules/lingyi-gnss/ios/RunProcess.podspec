Pod::Spec.new do |s|
  s.name = 'RunProcess'
  s.version = '1.0.0'
  s.summary = 'Native process identity for private workout recovery.'
  s.homepage = 'https://club.01aiedu.com'
  s.author = '01PLAYER'
  s.license = { :type => 'Proprietary' }
  s.source = { :path => '.' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
