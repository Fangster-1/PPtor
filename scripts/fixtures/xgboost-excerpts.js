'use strict';

// XGBoost 原稿第 1 页摘要与第 8 页表 3。数值顺序与原表一致。
module.exports = {
  abstract: 'Tree boosting is a highly effective and widely used machine learning method. In this paper, we describe a scalable end-to-end tree boosting system called XGBoost, which is used widely by data scientists to achieve state-of-the-art results on many machine learning challenges. We propose a novel sparsity-aware algorithm for sparse data and weighted quantile sketch for approximate tree learning. More importantly, we provide insights on cache access patterns, data compression and sharding to build a scalable tree boosting system. By combining these insights, XGBoost scales beyond billions of examples using far fewer resources than existing systems.',
  chinese: '提升树是一种高效且应用广泛的机器学习方法。本文介绍了可扩展的端到端提升树系统 XGBoost。数据科学家广泛使用这一系统，在多项机器学习挑战中取得了当时领先的成绩。我们针对稀疏数据提出了一种能利用稀疏性的算法，并提出用于近似建树的加权分位数摘要算法。更重要的是，我们说明了如何利用缓存访问模式、数据压缩和分片来构建可扩展的提升树系统。结合这些方法，XGBoost 可以处理数十亿乃至更多样本，所需资源远少于已有系统。',
  rows: [
    ['XGBoost', '0.6841', '0.8304'],
    ['XGBoost (colsample=0.5)', '0.6401', '0.8245'],
    ['scikit-learn', '28.51', '0.8302'],
    ['R.gbm', '1.032', '0.6224']
  ]
};
