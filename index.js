const React = require('react');
const { Component } = React;
const { ViewPropTypes } = ReactNative = require('react-native');
const createReactClass = require('create-react-class');
const PropTypes = require('prop-types');
const {
  Dimensions,
  View,
  Animated,
  ScrollView,
  Platform,
  StyleSheet,
  InteractionManager,
  I18nManager,
} = ReactNative;


const TimerMixin = require('react-timer-mixin');
const ViewPager = require('react-native-pager-view').default;

const SceneComponent = require('./SceneComponent');
const DefaultTabBar = require('./DefaultTabBar');
const ScrollableTabBarModule = require('./ScrollableTabBar');
const ScrollableTabBar = ScrollableTabBarModule.default || ScrollableTabBarModule;

// RTL 适配（Story 71352952 第 8 条）：iOS 系统/RN 原生层已对横向 ScrollView 做了
// RTL 适配——内容镜像排布（逻辑页 i 的原生偏移 = -i*width）、onScroll 上报统一为
// 逻辑域（显示逻辑页 i 时 JS 收到 i*width，round(offset/width) 原公式即可还原页号）。
// 库内唯一断点是 goToPage 的 scrollTo：caller x 经原生按 -(maxW-x) 镜像落地，
// 须传 (n-1-i)*width 才能显示逻辑页 i（contentOffset prop 则是原生直设语义，原公式即可）。
// 各 TabBar 的下划线几何镜像见 DefaultTabBar/ScrollableTabBar。
// 仅 iOS 链路启用：Android 走 react-native-pager-view（position 语义不同，另行适配）。
const isRTLEnabled = () => Platform.OS === 'ios' && I18nManager.isRTL;

const AnimatedViewPagerAndroid = Platform.OS === 'android' ?
  Animated.createAnimatedComponent(ViewPager) :
  undefined;

const ScrollableTabView = createReactClass({
  mixins: [TimerMixin,],
  statics: {
    DefaultTabBar,
    ScrollableTabBar,
  },
  scrollOnMountCalled: false,
  tabWillChangeWithoutGesture: false,

  propTypes: {
    tabBarPosition: PropTypes.oneOf(['top', 'bottom', 'overlayTop', 'overlayBottom',]),
    initialPage: PropTypes.number,
    page: PropTypes.number,
    onChangeTab: PropTypes.func,
    onScroll: PropTypes.func,
    renderTabBar: PropTypes.any,
    tabBarUnderlineStyle: ViewPropTypes.style,
    tabBarBackgroundColor: PropTypes.string,
    tabBarActiveTextColor: PropTypes.string,
    tabBarInactiveTextColor: PropTypes.string,
    tabBarTextStyle: PropTypes.object,
    style: ViewPropTypes.style,
    contentProps: PropTypes.object,
    scrollWithoutAnimation: PropTypes.bool,
    locked: PropTypes.bool,
    prerenderingSiblingsNumber: PropTypes.number,
    customUnifiedPlatform: PropTypes.bool, // 是否使用统一的scrollView作为全平台下的滑动视图
  },

  getDefaultProps() {
    return {
      tabBarPosition: 'top',
      initialPage: 0,
      page: -1,
      onChangeTab: () => { },
      onScroll: () => { },
      contentProps: {},
      scrollWithoutAnimation: false,
      locked: false,
      prerenderingSiblingsNumber: 0,
      customUnifiedPlatform: false,
    };
  },

  getInitialState() {
    const { style } = this.props;
    const containerWidth = ScrollableTabBarModule.getWidthFromStyle(style);
    let scrollValue;
    let scrollXIOS;
    let positionAndroid;
    let offsetAndroid;

    if (Platform.OS === 'ios' || this.props.customUnifiedPlatform) {
      // RTL 说明：iOS 原生层已把横向 ScrollView 镜像并把 onScroll 上报统一为
      // 「逻辑页 i ↔ JS offset = i*width」的逻辑域（见 isRTLEnabled 注释），
      // scrollXIOS 初值与 scrollValue 保持 LTR 原公式即为逻辑域；唯一断点是
      // goToPage 的 scrollTo（caller 域需镜像换算），见 goToPage。
      scrollXIOS = new Animated.Value(this.props.initialPage * containerWidth);
      const containerWidthAnimatedValue = new Animated.Value(containerWidth);
      // Need to call __makeNative manually to avoid a native animated bug. See
      // https://github.com/facebook/react-native/pull/14435
      containerWidthAnimatedValue.__makeNative();
      scrollValue = Animated.divide(scrollXIOS, containerWidthAnimatedValue);

      const callListeners = this._polyfillAnimatedValue(scrollValue);
      scrollXIOS.addListener(
        ({ value, }) => callListeners(value / this.state.containerWidth)
      );
    } else {
      positionAndroid = new Animated.Value(this.props.initialPage);
      offsetAndroid = new Animated.Value(0);
      scrollValue = Animated.add(positionAndroid, offsetAndroid);

      const callListeners = this._polyfillAnimatedValue(scrollValue);
      let positionAndroidValue = this.props.initialPage;
      let offsetAndroidValue = 0;
      positionAndroid.addListener(({ value, }) => {
        positionAndroidValue = value;
        callListeners(positionAndroidValue + offsetAndroidValue);
      });
      offsetAndroid.addListener(({ value, }) => {
        offsetAndroidValue = value;
        callListeners(positionAndroidValue + offsetAndroidValue);
      });
    }

    return {
      currentPage: this.props.initialPage,
      scrollValue,
      scrollXIOS,
      positionAndroid,
      offsetAndroid,
      containerWidth,
      sceneKeys: this.newSceneKeys({ currentPage: this.props.initialPage, }),
    };
  },

  componentDidUpdate(prevProps) {
    if (this.props.children !== prevProps.children) {
      this.updateSceneKeys({ page: this.state.currentPage, children: this.props.children, });
    }

    if (this.props.page >= 0 && this.props.page !== this.state.currentPage) {
      this.goToPage(this.props.page);
    }
  },

  componentWillUnmount() {
    if (Platform.OS === 'ios' || this.props.customUnifiedPlatform) {
      this.state.scrollXIOS.removeAllListeners();
    } else {
      this.state.positionAndroid.removeAllListeners();
      this.state.offsetAndroid.removeAllListeners();
    }
  },

  goToPage(pageNumber) {
    if (Platform.OS === 'ios' || this.props.customUnifiedPlatform) {
      const totalPages = this._children().length;
      const callerPage = isRTLEnabled() ? totalPages - 1 - pageNumber : pageNumber;
      const offset = callerPage * this.state.containerWidth;
      if (this.scrollView) {
        this.scrollView.scrollTo({ x: offset, y: 0, animated: !this.props.scrollWithoutAnimation, });
        // RTL：scrollTo 的滚动事件在 native 驱动下不回传 JS（scrollValue 的
        // divide 节点 listener 不触发，NaviTabBar 下划线卡帧），程序化切页时
        // 直接把目标逻辑值喂给同一批 listeners 保证终态正确（ScrollableTabBar
        // 因在测量/布局回调里主动拉值不受影响）；momentum 事件随后会把 caller
        // 域 x 回传，由 _onMomentumScrollBeginAndEnd 的 RTL 换算还原逻辑页
        if (isRTLEnabled() && this._scrollValueListeners) {
          const targetRatio = pageNumber;
          this._scrollValueListeners.forEach((listener) => listener({ value: targetRatio, }));
        }
      }
    } else {
      if (this.scrollView) {
        this.tabWillChangeWithoutGesture = true;
        if (this.props.scrollWithoutAnimation) {
          this.scrollView.setPageWithoutAnimation(pageNumber);
        } else {
          this.scrollView.setPage(pageNumber);
        }
      }
    }

    const currentPage = this.state.currentPage;
    this.updateSceneKeys({
      page: pageNumber,
      callback: this._onChangeTab.bind(this, currentPage, pageNumber),
    });
  },

  renderTabBar(props) {
    if (this.props.renderTabBar === false) {
      return null;
    } else if (this.props.renderTabBar) {
      return React.cloneElement(this.props.renderTabBar(props), props);
    } else {
      return <DefaultTabBar {...props} />;
    }
  },

  updateSceneKeys({ page, children = this.props.children, callback = () => { }, }) {
    let newKeys = this.newSceneKeys({ previousKeys: this.state.sceneKeys, currentPage: page, children, });
    this.setState({ currentPage: page, sceneKeys: newKeys, }, callback);
  },

  newSceneKeys({ previousKeys = [], currentPage = 0, children = this.props.children, }) {
    let newKeys = [];
    this._children(children).forEach((child, idx) => {
      let key = this._makeSceneKey(child, idx);
      if (this._keyExists(previousKeys, key) ||
        this._shouldRenderSceneKey(idx, currentPage)) {
        newKeys.push(key);
      }
    });
    return newKeys;
  },

  // Animated.add and Animated.divide do not currently support listeners so
  // we have to polyfill it here since a lot of code depends on being able
  // to add a listener to `scrollValue`. See https://github.com/facebook/react-native/pull/12620.
  _polyfillAnimatedValue(animatedValue) {

    const listeners = new Set();
    // 暴露给 _onScroll 做兜底驱动：scrollXIOS 是 native 驱动节点，其 JS 回调
    // （本 polyfill 链的唯一触发源）在部分时序下不触发（RTL 实测 NaviTabBar
    // 下划线卡帧），onScroll 的 JS 事件每帧必达，用它兜底驱动同一批 listeners
    this._scrollValueListeners = listeners;
    const addListener = (listener) => {
      listeners.add(listener);
    };

    const removeListener = (listener) => {
      listeners.delete(listener);
    };

    const removeAllListeners = () => {
      listeners.clear();
    };

    animatedValue.addListener = addListener;
    animatedValue.removeListener = removeListener;
    animatedValue.removeAllListeners = removeAllListeners;

    return (value) => listeners.forEach(listener => listener({ value, }));
  },

  _shouldRenderSceneKey(idx, currentPageKey) {
    let numOfSibling = this.props.prerenderingSiblingsNumber;
    return (idx < (currentPageKey + numOfSibling + 1) &&
      idx > (currentPageKey - numOfSibling - 1));
  },

  _keyExists(sceneKeys, key) {
    return sceneKeys.find((sceneKey) => key === sceneKey);
  },

  _makeSceneKey(child, idx) {
    return (child.props.sceneKey || child.props.tabLabel) + '_' + idx;
  },

  renderScrollableContent() {
    if (Platform.OS === 'ios' || this.props.customUnifiedPlatform) {
      const scenes = this._composeScenes();
      // RTL：contentOffset 是「原生直设」语义（x 会被原生取负落到 RTL 负域），
      // 与 scrollTo 的 caller 翻转(-(maxW-x))不同源，保持 LTR 原公式即可正确定位。
      // 注意它是受控 prop：RTL 下 x=0 恰好对应原生 0（第 1 个页签/最右端）。
      return <Animated.ScrollView
        horizontal
        pagingEnabled
        automaticallyAdjustContentInsets={false}
        contentOffset={{ x: this.props.initialPage * this.state.containerWidth, }}
        ref={(scrollView) => { this.scrollView = scrollView; }}
        onScroll={Animated.event(
          [{ nativeEvent: { contentOffset: { x: this.state.scrollXIOS, }, }, },],
          {
            useNativeDriver: true,
            // listener: this._onScroll,
            listener: (e) => {
              this._onScroll(e);
            },
          }
        )}
        onMomentumScrollBegin={this._onMomentumScrollBeginAndEnd}
        onMomentumScrollEnd={this._onMomentumScrollBeginAndEnd}
        scrollEventThrottle={16}
        scrollsToTop={false}
        showsHorizontalScrollIndicator={false}
        scrollEnabled={!this.props.locked}
        directionalLockEnabled
        alwaysBounceVertical={false}
        keyboardDismissMode="on-drag"
        {...this.props.contentProps}
      >
        {scenes}
      </Animated.ScrollView>;
    } else {
      const scenes = this._composeScenes();
      return <AnimatedViewPagerAndroid
        key={this._children().length}
        style={styles.scrollableContentAndroid}
        initialPage={this.props.initialPage}
        onPageSelected={this._updateSelectedPage}
        keyboardDismissMode="on-drag"
        scrollEnabled={!this.props.locked}
        onPageScroll={Animated.event(
          [{
            nativeEvent: {
              position: this.state.positionAndroid,
              offset: this.state.offsetAndroid,
            },
          },],
          {
            useNativeDriver: true,
            // listener: this._onScroll,
            listener: (e) => {
              this._onScroll(e);
            },
          },
        )}
        ref={(scrollView) => { this.scrollView = scrollView; }}
        {...this.props.contentProps}
      >
        {scenes}
      </AnimatedViewPagerAndroid>;
    }
  },

  _composeScenes() {
    return this._children().map((child, idx) => {
      let key = this._makeSceneKey(child, idx);
      return <SceneComponent
        key={child.key}
        shouldUpdated={this._shouldRenderSceneKey(idx, this.state.currentPage)}
        style={{ width: this.state.containerWidth, }}
      >
        {this._keyExists(this.state.sceneKeys, key) ? child : <View tabLabel={child.props.tabLabel} />}
      </SceneComponent>;
    });
  },

  _onMomentumScrollBeginAndEnd(e) {
    const offsetX = e.nativeEvent.contentOffset.x;
    const page = Math.round(offsetX / this.state.containerWidth);
    // RTL：程序化切页（goToPage）触发的 momentum 会把 caller 域 x 回传，
    // round 后得到镜像页号，须换算回逻辑页；手势滑动路径的 offsetX 语义
    // 未见单独验证，暂按同源处理
    const resolvedPage = isRTLEnabled()
      ? this._children().length - 1 - page
      : page;
    if (this.state.currentPage !== resolvedPage) {
      this._updateSelectedPage(resolvedPage);
    }
  },

  _updateSelectedPage(nextPage) {
    let localNextPage = nextPage;
    if (typeof localNextPage === 'object') {
      localNextPage = nextPage.nativeEvent.position;
    }

    const currentPage = this.state.currentPage;
    !this.tabWillChangeWithoutGesture && this.updateSceneKeys({
      page: localNextPage,
      callback: this._onChangeTab.bind(this, currentPage, localNextPage),
    });
    this.tabWillChangeWithoutGesture = false;
  },

  _onChangeTab(prevPage, currentPage) {
    this.props.onChangeTab({
      i: currentPage,
      ref: this._children()[currentPage],
      from: prevPage,
    });
  },

  _onScroll(e) {
    if (Platform.OS === 'ios' || this.props.customUnifiedPlatform) {
      const offsetX = e.nativeEvent.contentOffset.x;
      if (offsetX === 0 && !this.scrollOnMountCalled) {
        this.scrollOnMountCalled = true;
      } else {
        this.props.onScroll(offsetX / this.state.containerWidth);
      }
      // 兜底驱动 scrollValue 的 polyfill listeners（幂等，与 scrollXIOS 的 JS 回调同形）
      if (this._scrollValueListeners && this.state.containerWidth > 0) {
        const ratio = offsetX / this.state.containerWidth;
        this._scrollValueListeners.forEach((listener) => listener({ value: ratio, }));
      }
    } else {
      const { position, offset, } = e.nativeEvent;
      this.props.onScroll(position + offset);
    }
  },

  _handleLayout(e) {
    const { width, height } = e.nativeEvent.layout;

    if (!width || width <= 0 || Math.round(width) === Math.round(this.state.containerWidth)) {
      return;
    }

    if (Platform.OS === 'ios' || this.props.customUnifiedPlatform) {
      const containerWidthAnimatedValue = new Animated.Value(width);
      // Need to call __makeNative manually to avoid a native animated bug. See
      // https://github.com/facebook/react-native/pull/14435
      containerWidthAnimatedValue.__makeNative();
      scrollValue = Animated.divide(this.state.scrollXIOS, containerWidthAnimatedValue);
      this.setState({ containerWidth: width, scrollValue, });
    } else {
      this.setState({ containerWidth: width, });
    }
    // RTL：实测该重定位在 RTL 下会把内容拉到末页（caller 域与原生翻转的交互未收敛），
    // 先跳过——首帧定位由 contentOffset prop 保证，宽度变化的场景（旋转/分屏）留待验证
    if (isRTLEnabled()) {
      return;
    }
    this.requestAnimationFrame(() => {
      this.goToPage(this.state.currentPage);
    });
  },

  _children(children = this.props.children) {
    return React.Children.map(children, (child) => child);
  },

  render() {
    let overlayTabs = (this.props.tabBarPosition === 'overlayTop' || this.props.tabBarPosition === 'overlayBottom');
    let tabBarProps = {
      goToPage: this.goToPage,
      tabs: this._children().map((child) => child.props.tabLabel),
      activeTab: this.state.currentPage,
      scrollValue: this.state.scrollValue,
      containerWidth: this.state.containerWidth,
    };

    if (this.props.tabBarBackgroundColor) {
      tabBarProps.backgroundColor = this.props.tabBarBackgroundColor;
    }
    if (this.props.tabBarActiveTextColor) {
      tabBarProps.activeTextColor = this.props.tabBarActiveTextColor;
    }
    if (this.props.tabBarInactiveTextColor) {
      tabBarProps.inactiveTextColor = this.props.tabBarInactiveTextColor;
    }
    if (this.props.tabBarTextStyle) {
      tabBarProps.textStyle = this.props.tabBarTextStyle;
    }
    if (this.props.tabBarUnderlineStyle) {
      tabBarProps.underlineStyle = this.props.tabBarUnderlineStyle;
    }
    if (overlayTabs) {
      tabBarProps.style = {
        position: 'absolute',
        left: 0,
        right: 0,
        [this.props.tabBarPosition === 'overlayTop' ? 'top' : 'bottom']: 0,
      };
    }

    return <View style={[styles.container, this.props.style, ]} onLayout={this._handleLayout}>
        {(Platform.OS === "ios" || this.props.customUnifiedPlatform) && <View style={{position: "absolute",height: "100%",width: 10,left: 0,top: 44}}/>}
        {(Platform.OS === "ios" || this.props.customUnifiedPlatform) && <View style={{position: "absolute",height: "100%",width: 10,left: 0,top: 44}}/>}
      {this.props.tabBarPosition === 'top' && this.renderTabBar(tabBarProps)}
      {this.renderScrollableContent()}
      {(this.props.tabBarPosition === 'bottom' || overlayTabs) && this.renderTabBar(tabBarProps)}
    </View>;
  },
});

module.exports = ScrollableTabView;

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollableContentAndroid: {
    flex: 1,
  },
});
